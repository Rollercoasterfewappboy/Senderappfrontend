import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import axios from '../../utils/apiClient';
import ReactQuill from 'react-quill';
import 'react-quill/dist/quill.snow.css';
import PlaceholderInsertModal from '../../components/common/PlaceholderInsertModal';
import { htmlToPlainText as sanitizeHtmlToPlainText } from '../../utils/htmlSanitizer';
import { FiImage, FiTrash2, FiLink } from 'react-icons/fi';
import { loadCompositionDraftFiles, saveCompositionDraftFiles } from '../../utils/compositionDraftFiles';

// ============================================================
// DEFENSIVE HELPER: Safely convert FileList or array-like objects
// ============================================================
function safeConvertToArray(obj) {
  if (!obj) return [];
  if (Array.isArray(obj)) return obj;
  
  try {
    if (typeof obj === 'object' && 'length' in obj) {
      return Array.from(obj);
    }
  } catch (e) {
    console.warn('[EmailCompose] Failed to convert to array:', e.message);
  }
  
  return [];
}

// Helper to extract body content from HTML if it's a full document
const extractBodyContent = (html) => {
  if (!html) return '';
  
  // Check if this is a full HTML document
  if (html.includes('<!DOCTYPE') || html.includes('<html')) {
    // Extract content between <body> tags
    const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
    if (bodyMatch && bodyMatch[1]) {
      return bodyMatch[1].trim();
    }
  }
  
  return html;
};

// Helper: Detect placeholders in text
const detectPlaceholders = (text) => {
  if (!text) return [];
  const regex = /\[([A-Za-z0-9_]+)(?:\|([^\]]*))\]/g;
  const placeholders = [];
  let match;
  while ((match = regex.exec(text)) !== null) {
    const placeholder = `[${match[1]}]`;
    if (!placeholders.includes(placeholder)) {
      placeholders.push(placeholder);
    }
  }
  return placeholders;
};

const extractMeaningfulSubjectPhrase = (headings = [], paragraphs = [], ctaText = '', subject = '', visibleText = '') => {
  const candidates = [];
  const addCandidate = (value, baseScore = 0) => {
    if (!value || typeof value !== 'string') return;
    const normalized = htmlToPlainText(value)
      .replace(/^re:\s*/i, '')
      .replace(/^subject:\s*/i, '')
      .replace(/^hello\s+/i, '')
      .replace(/^hi\s+/i, '')
      .trim();
    if (!normalized) return;
    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length < 2 || words.length > 12) return;
    if (/^(important update|business update|message from|update from|follow up|thank you|hello|hi)$/i.test(normalized)) return;

    let score = baseScore;
    if (words.length <= 4) score += 2;
    if (/^(your|the|a|an|this|that|please|we|our)\b/i.test(normalized)) score -= 1;
    if (/\b(payroll|statement|invoice|receipt|payment|order|proposal|quote|quotation|contract|support|report|benefits|hr|human resources|announcement|launch)\b/i.test(normalized)) score += 4;
    if (/\b(ready|available|updated|review|follow up|response|confirmation|request|status|reminder|notice)\b/i.test(normalized)) score += 2;
    candidates.push({ value: normalized, score });
  };

  headings.forEach((heading) => addCandidate(heading, 6));
  paragraphs.forEach((paragraph) => addCandidate(paragraph, 3));
  if (ctaText) addCandidate(ctaText, 2);
  if (subject) addCandidate(subject, 2);
  if (visibleText) addCandidate(visibleText, 1);

  if (candidates.length === 0) return '';
  candidates.sort((a, b) => b.score - a.score || a.value.length - b.value.length);
  return candidates[0].value;
};

const inferDepartmentContext = (text) => {
  const combined = String(text || '').toLowerCase();
  if (/payroll|salary|pay stub|pay period|w-2|direct deposit/.test(combined)) return 'payroll';
  if (/benefit|benefits|insurance|open enrollment|hr|human resources/.test(combined)) return 'hr';
  if (/invoice|billing|payment|receipt|finance|accounts/.test(combined)) return 'finance';
  if (/support|help|issue|question|ticket/.test(combined)) return 'support';
  if (/proposal|quote|quotation|sales|offer|estimate/.test(combined)) return 'sales';
  if (/contract|legal|agreement|nda|mou/.test(combined)) return 'legal';
  return 'general';
};

const buildFrontendEmailAnalysis = (draft) => {
  const bodyHtml = extractBodyContent(draft.body || '');
  const bodyText = htmlToPlainText(bodyHtml);
  const visibleText = [draft.bodyPlainText, bodyText, bodyHtml]
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();

  const headings = [...bodyHtml.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)]
    .map((match) => htmlToPlainText(match[1]))
    .filter(Boolean);
  const paragraphs = [...bodyHtml.matchAll(/<p[^>]*>([\s\S]*?)<\/p>/gi)]
    .map((match) => htmlToPlainText(match[1]))
    .filter(Boolean);
  const listItems = [...bodyHtml.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)]
    .map((match) => htmlToPlainText(match[1]))
    .filter(Boolean);
  const links = [...bodyHtml.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)]
    .map((match) => ({ text: htmlToPlainText(match[2]), url: match[1] }))
    .filter((link) => link.text || link.url);

  const attachmentNames = Array.isArray(draft.attachments)
    ? draft.attachments.map((file) => String(file?.name || file?.filename || '').trim()).filter(Boolean)
    : [];

  const combinedText = [
    visibleText,
    draft.subject,
    draft.ctaText,
    draft.ctaLink,
    ...headings,
    ...paragraphs,
    ...listItems,
    ...attachmentNames,
  ].filter(Boolean).join(' ').toLowerCase();

  const tokens = Array.from(new Set(combinedText.split(/[^a-z0-9]+/).filter(Boolean)));

  const category = /invoice|billing statement|balance due|amount due|payment due|statement/i.test(combinedText)
    ? 'invoice'
    : /receipt|payment received|paid in full|payment confirmation|thank you for your payment/i.test(combinedText)
      ? 'receipt'
      : /payment request|please pay|pay now|payment reminder|payment is due/i.test(combinedText)
        ? 'payment'
        : /support|help|issue|question|concern|ticket|request for assistance|trouble/i.test(combinedText)
          ? 'support'
          : /order confirmation|order number|your order|purchase order|shipment|fulfillment|tracking/i.test(combinedText)
            ? 'order'
            : /proposal|project proposal|business proposal|pitch|offer/i.test(combinedText)
              ? 'proposal'
              : /quotation|quote request|price quote|pricing quote|estimate/i.test(combinedText)
                ? 'quotation'
                : /contract|agreement|terms and conditions|nda|mou|signed contract/i.test(combinedText)
                  ? 'contract'
                  : /report|summary|analytics|monthly report|quarterly report|performance report/i.test(combinedText)
                    ? 'report'
                    : /marketing|campaign|newsletter|promotion|announcement|launch/i.test(combinedText)
                      ? 'marketing'
                      : 'general';

  const intent = category === 'invoice' || category === 'receipt' || category === 'payment'
    ? 'billing'
    : category === 'order'
      ? 'order'
      : category === 'proposal' || category === 'quotation'
        ? 'sales'
        : category === 'contract'
          ? 'legal'
          : category === 'support'
            ? 'support'
            : category === 'marketing'
              ? 'marketing'
              : category === 'report'
                ? 'operations'
                : 'general';

  const businessName = [draft.fromName, draft.fromEmail?.split('@')[0], 'Business']
    .filter(Boolean)[0] || 'Business';

  const subjectPhrase = extractMeaningfulSubjectPhrase(headings, paragraphs, draft.ctaText || '', draft.subject || '', visibleText);
  const departmentHint = inferDepartmentContext([visibleText, ...headings, ...paragraphs, ...listItems].join(' '));

  return {
    category,
    intent,
    businessName,
    visibleText,
    htmlText: bodyHtml,
    headings,
    paragraphs,
    listItems,
    links,
    ctaText: draft.ctaText || '',
    ctaLink: draft.ctaLink || '',
    tokens,
    attachmentNames,
    subjectPhrase,
    departmentHint,
    selectionHints: {
      category,
      intent,
      businessName,
      recipientEmail: '',
      ctaText: draft.ctaText || '',
    },
  };
};

// Suppress findDOMNode warning for react-quill by patching console.error
const originalError = console.error;
const patchedError = (...args) => {
  if (args[0]?.includes?.('findDOMNode') || (typeof args[0] === 'string' && args[0].includes('findDOMNode'))) {
    return;
  }
  originalError(...args);
};
console.error = patchedError;

// =====================
// Utility: Convert HTML to Plain Text
// =====================
const htmlToPlainText = (html) => {
  if (!html) return '';
  
  // First, try the sanitizer utility
  let plainText = sanitizeHtmlToPlainText(html);
  
  // CRITICAL: Strip remaining HTML tags and decode entities
  plainText = plainText
    .replace(/<[^>]*>/g, '') // Remove all remaining HTML tags
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
  
  return plainText;
};

export default function EmailCompose({ onSend, onJobControl, onOpenSettings, fromEmailDefault, subjectMode = 'Manual', fromNameSelectionMode = 'Manual', activeJobId = null, activeJobState = null, activeJobSummary = null }) {
  const [form, setForm] = useState({
    to: '',
    bcc: '',
    replyTo: '',
    subject: '',
    fromName: '',
    fromEmail: '',
    body: '', // HTML version
    bodyPlainText: '', // Plain text version
    ctaText: '', // Call-to-Action text (optional)
    ctaLink: '', // Call-to-Action link (optional)
    attachments: [], // Initialize as empty array, not null
    // attachments are File objects; you can rename them (including placeholders) below
  });
  const [sending, setSending] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [cancelled, setCancelled] = useState(false);
  const [error, setError] = useState(null);
  const [ipAuthError, setIpAuthError] = useState(null);
  const [success, setSuccess] = useState(null);
  // Delivery report returned from backend after an email send attempt
  const [deliveryReport, setDeliveryReport] = useState(null);
  const handledTerminalJobRef = useRef(null);
  const [attachmentPreviews, setAttachmentPreviews] = useState([]);
  const [previewingSubject, setPreviewingSubject] = useState(false);
  const [previewError, setPreviewError] = useState(null);
  const [generatedSubjectPreview, setGeneratedSubjectPreview] = useState(null);
  const [previewingSender, setPreviewingSender] = useState(false);
  const [senderPreview, setSenderPreview] = useState(null);
  const [senderPreviewError, setSenderPreviewError] = useState(null);
  // ✨ Attachment filenames can include placeholders like {RECIPIENT_EMAIL}, {RECIPIENT_NAME}, {CURRENT_DATE}
  // Examples: invoice_{RECIPIENT_EMAIL}.pdf | report_{CURRENT_DATE}_{RECIPIENT_NAME}.docx | statement_{CURRENT_DATE}_{RECIPIENT_DOMAIN}.pdf
  // Placeholders are rendered per recipient when the email is sent.
  
  const [showPlaceholderModal, setShowPlaceholderModal] = useState(false);
  const [placeholderInsertMode, setPlaceholderInsertMode] = useState('subject'); // 'subject', 'body', 'plainText', 'ctaText', or 'ctaLink'
  const [showPlaceholderConfirm, setShowPlaceholderConfirm] = useState(false);
  const [detectedPlaceholders, setDetectedPlaceholders] = useState([]);
  const fileInputRef = useRef();
  
  // Image in email body
  const [bodyImage, setBodyImage] = useState(null);
  const [bodyImagePreview, setBodyImagePreview] = useState(null);
  const [bodyImageLink, setBodyImageLink] = useState('');
  const [liveAnalysis, setLiveAnalysis] = useState(null);
  const [useHtml, setUseHtml] = useState(true);
  const [useRawHtml, setUseRawHtml] = useState(false);
  const [htmlAlignment, setHtmlAlignment] = useState('center');
  const [htmlMarginTop, setHtmlMarginTop] = useState(24);
  const [htmlMarginBottom, setHtmlMarginBottom] = useState(16);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const draftDirtyRef = useRef(false);
  const draftDataRef = useRef({});
  const draftSaveQueueRef = useRef(Promise.resolve());
  const latestDraftRef = useRef(null);
  const savedFilesRef = useRef(null);
  const hydratedRef = useRef(false);
  const draftClearedRef = useRef(false);

  const markDraftDirty = () => {
    draftDirtyRef.current = true;
    draftClearedRef.current = false;
  };

  const buildDraftData = () => ({
    ...draftDataRef.current,
    form: { ...form, attachments: [] },
    useHtml,
    useRawHtml,
    htmlAlignment,
    htmlMarginTop,
    htmlMarginBottom,
    bodyImagePreview: bodyImagePreview || null,
    bodyImageName: bodyImage?.name || null,
    bodyImageLink,
    attachmentReferences: (Array.isArray(form.attachments) ? form.attachments : []).map(file => ({
      name: file.name,
      size: file.size,
      type: file.type,
      lastModified: file.lastModified,
    })),
    savedAt: Math.max(Date.now(), (Number(draftDataRef.current.savedAt) || 0) + 1),
  });

  const persistDraft = (draftData) => {
    if (draftClearedRef.current) return;
    try {
      localStorage.setItem('inboxguaranteed-email-draft', JSON.stringify(draftData));
    } catch (error) {
      console.warn('[EmailCompose] Unable to save local email draft:', error?.message || error);
    }
    draftSaveQueueRef.current = draftSaveQueueRef.current
      .then(async () => {
        if (draftClearedRef.current) return;
        await axios.put('/composition/drafts/active/email', {
          title: draftData.form?.subject || '',
          data: draftData,
        });
      })
      .catch((error) => {
        console.warn('[EmailCompose] Unable to sync email draft:', error?.message || error);
      });
  };

  useEffect(() => {
    if (activeJobId) {
      setSending(true);
    }
  }, [activeJobId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let localDraft = null;
      try {
        localDraft = JSON.parse(localStorage.getItem('inboxguaranteed-email-draft') || 'null');
      } catch (error) {
        console.warn('[EmailCompose] Unable to read local email draft:', error?.message || error);
      }

      let serverDraft = null;
      try {
        const response = await axios.get('/composition/drafts/active/email');
        const draft = response.data?.draft;
        if (draft) {
          serverDraft = {
            data: draft.data || {},
            savedAt: Number(draft.data?.savedAt) || new Date(draft.updatedAt || draft.createdAt || 0).getTime(),
          };
        }
      } catch (error) {
        console.warn('[EmailCompose] Unable to load server email draft:', error?.message || error);
      }

      if (cancelled) return;
      const localSavedAt = Number(localDraft?.savedAt) || 0;
      const serverSavedAt = Number(serverDraft?.savedAt) || 0;
      const data = localDraft && (!serverDraft || localSavedAt > serverSavedAt)
        ? localDraft
        : serverDraft?.data || localDraft;

      if (data && !draftDirtyRef.current) {
        draftDataRef.current = data;
        const attachments = await loadCompositionDraftFiles('email').catch((error) => {
          console.warn('[EmailCompose] Unable to restore email attachments:', error?.message || error);
          return [];
        });
        if (cancelled) return;
        const references = Array.isArray(data.attachmentReferences) ? data.attachmentReferences : [];
        const attachmentsMatchDraft = attachments.length === references.length
          && attachments.every((file, index) => (
            file.name === references[index].name
            && file.size === references[index].size
          ));
        const restoredAttachments = attachmentsMatchDraft ? attachments : [];
        const previews = restoredAttachments.map((file) => ({
          type: file.type?.startsWith('image/') ? 'image' : file.type === 'application/pdf' ? 'pdf' : 'file',
          ...(file.type?.startsWith('image/') || file.type === 'application/pdf' ? { url: URL.createObjectURL(file) } : {}),
          name: file.name,
        }));
        setForm((previous) => ({
          ...previous,
          ...(data.form || {}),
          attachments: restoredAttachments,
        }));
        setAttachmentPreviews(restoredAttachments.length
          ? previews
          : references.map(reference => ({ ...reference, type: 'file', isDraftReference: true })));
        if (data.useHtml !== undefined) setUseHtml(data.useHtml);
        if (data.useRawHtml !== undefined) setUseRawHtml(data.useRawHtml);
        if (data.htmlAlignment) setHtmlAlignment(data.htmlAlignment);
        if (Number.isFinite(data.htmlMarginTop)) setHtmlMarginTop(data.htmlMarginTop);
        if (Number.isFinite(data.htmlMarginBottom)) setHtmlMarginBottom(data.htmlMarginBottom);
        if (data.bodyImagePreview) {
          setBodyImagePreview(data.bodyImagePreview);
          setBodyImageLink(data.bodyImageLink || '');
          setBodyImage({ name: data.bodyImageName || 'email-image', type: 'image/*' });
        }
      }
      hydratedRef.current = true;
      setDraftLoaded(true);
    })();
    return () => { cancelled = true; };
  }, []);

  useLayoutEffect(() => {
    if (!draftLoaded || draftClearedRef.current) return undefined;
    const data = buildDraftData();
    draftDataRef.current = data;
    latestDraftRef.current = data;
    try {
      localStorage.setItem('inboxguaranteed-email-draft', JSON.stringify(data));
    } catch (error) {
      console.warn('[EmailCompose] Unable to save local email draft:', error?.message || error);
    }
    const files = form.attachments || [];
    if (savedFilesRef.current !== files) {
      savedFilesRef.current = files;
      draftSaveQueueRef.current = draftSaveQueueRef.current
        .then(() => draftClearedRef.current ? undefined : saveCompositionDraftFiles('email', files))
        .catch((error) => {
          console.warn('[EmailCompose] Unable to persist local email attachments:', error?.message || error);
        });
    }
    const timer = setTimeout(() => {
      persistDraft(data);
    }, 700);
    return () => clearTimeout(timer);
  }, [draftLoaded, form, useHtml, useRawHtml, htmlAlignment, htmlMarginTop, htmlMarginBottom, bodyImagePreview, bodyImage, bodyImageLink]);

  useEffect(() => () => {
    if (hydratedRef.current && !draftClearedRef.current && latestDraftRef.current) persistDraft(latestDraftRef.current);
  }, []);

  useEffect(() => {
    const terminalState = ['Cancelled', 'Partially Cancelled', 'Completed', 'Failed'].includes(activeJobState);
    if (!terminalState) {
      handledTerminalJobRef.current = null;
      return;
    }
    const terminalKey = `${activeJobId || 'last'}:${activeJobState}`;
    if (handledTerminalJobRef.current === terminalKey) return;
    handledTerminalJobRef.current = terminalKey;
    setSending(false);
    setPendingAction(null);
    setDeliveryReport(activeJobSummary || { total: 0, successful: 0, failed: 0 });
    if (activeJobState === 'Cancelled' || activeJobState === 'Partially Cancelled') {
      setCancelled(true);
      setError(null);
      setSuccess(null);
    } else if (activeJobState === 'Completed') {
      setCancelled(false);
      setSuccess('Email sending completed.');
    } else {
      setError('Email sending failed.');
    }
  }, [activeJobId, activeJobState, activeJobSummary]);

  // allow attachment renaming (we keep previews and form attachments in sync)
  const handleRenameAttachment = (idx, newName) => {
    markDraftDirty();
    setAttachmentPreviews(prev => {
      const copy = [...prev];
      copy[idx] = { ...copy[idx], name: newName };
      return copy;
    });
    setForm(prev => {
      const copy = [...prev.attachments];
      if (copy[idx]) {
        const file = copy[idx];
        const renamedFile = new File([file], newName, { type: file.type });
        copy[idx] = renamedFile;
      }
      return { ...prev, attachments: copy };
    });
  };

  // Remove an attachment by index (update previews and form.attachments)
  const handleRemoveAttachment = (idx) => {
    markDraftDirty();
    setAttachmentPreviews((prev) => {
      const copy = [...prev];
      const removed = copy.splice(idx, 1)[0];
      // Revoke any object URL to avoid memory leak
      if (removed && removed.url) {
        try { URL.revokeObjectURL(removed.url); } catch (e) {}
      }
      return copy;
    });

    setForm((prev) => {
      const copy = Array.isArray(prev.attachments) ? [...prev.attachments] : [];
      copy.splice(idx, 1);
      // Reset the file input so it doesn't hold the old FileList
      try { if (fileInputRef.current) fileInputRef.current.value = ''; } catch (e) {}
      return { ...prev, attachments: copy };
    });
  };

  const bodyImageInputRef = useRef();
  const quillRef = useRef(null);

  // Helper to auto-generate plain text from HTML if empty
  const getAutoPlainText = (htmlContent, manualPlainText) => {
    // ✅ CRITICAL FIX: ALWAYS clean plain text through htmlToPlainText
    // This removes extra whitespace, blank lines, and HTML markup
    // whether the text is user-provided or auto-generated
    
    let plainTextToClean = manualPlainText && manualPlainText.trim() 
      ? manualPlainText 
      : htmlToPlainText(htmlContent);
    
    // Apply aggressive whitespace cleanup
    plainTextToClean = plainTextToClean
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)  // Remove blank lines
      .join('\n\n');  // Join with max 2 newlines
    
    // Final cleanup: max 2 consecutive newlines
    plainTextToClean = plainTextToClean.replace(/\n\n\n+/g, '\n\n');
    
    return plainTextToClean.trim();
  };
  // track whether user wants to include an HTML body

  // Set default From Email from settings
  useEffect(() => {
    if (fromEmailDefault && !form.fromEmail) {
      setForm((prev) => ({ ...prev, fromEmail: fromEmailDefault }));
    }
  }, [fromEmailDefault]);

  // Whenever user edits major fields we clear previous send feedback
  useEffect(() => {
    // note: intentionally shallow list of fields that impact recipients/content
    setDeliveryReport(null);
    setSuccess(null);
    setError(null);
  }, [form.to, form.bcc, form.subject, form.body, form.bodyPlainText, form.ctaText, form.ctaLink]);

  useEffect(() => {
    const analysis = buildFrontendEmailAnalysis({
      ...form,
      fromName: form.fromName || fromEmailDefault || 'Business',
      fromEmail: form.fromEmail || fromEmailDefault || '',
    });
    setLiveAnalysis(analysis);
  }, [form.subject, form.body, form.bodyPlainText, form.ctaText, form.ctaLink, form.fromName, form.fromEmail, form.attachments, fromEmailDefault]);

  const handleChange = (e) => {
    markDraftDirty();
    const { name, value, files } = e.target;
    if (name === 'attachments') {
      // Use safe conversion helper
      const attachmentsArray = safeConvertToArray(files);
      setForm((prev) => ({ ...prev, attachments: attachmentsArray }));
      // Preview attachments
      const previews = [];
      if (attachmentsArray.length > 0) {
        attachmentsArray.forEach((file) => {
          if (file.type.startsWith('image/')) {
            previews.push({ type: 'image', url: URL.createObjectURL(file), name: file.name });
          } else if (file.type === 'application/pdf') {
            previews.push({ type: 'pdf', url: URL.createObjectURL(file), name: file.name });
          } else {
            previews.push({ type: 'file', name: file.name });
          }
        });
      }
      setAttachmentPreviews(previews);
    } else {
      setForm((prev) => ({ ...prev, [name]: value }));
    }
  };

  const handleInsertPlaceholder = (placeholder) => {
    markDraftDirty();
    if (placeholderInsertMode === 'subject') {
      setForm((prev) => ({
        ...prev,
        subject: prev.subject + placeholder,
      }));
    } else if (placeholderInsertMode === 'body') {
      // Insert placeholder into ReactQuill editor
      setForm((prev) => ({
        ...prev,
        body: prev.body + placeholder,
      }));
    } else if (placeholderInsertMode === 'plainText') {
      setForm((prev) => ({
        ...prev,
        bodyPlainText: prev.bodyPlainText + placeholder,
      }));
    } else if (placeholderInsertMode === 'ctaText') {
      setForm((prev) => ({
        ...prev,
        ctaText: prev.ctaText + placeholder,
      }));
    } else if (placeholderInsertMode === 'ctaLink') {
      setForm((prev) => ({
        ...prev,
        ctaLink: prev.ctaLink + placeholder,
      }));
    }
    setShowPlaceholderModal(false);
  };

  const openPlaceholderModal = (mode) => {
    setPlaceholderInsertMode(mode);
    setShowPlaceholderModal(true);
  };

  const handlePreviewSubject = async () => {
    if (previewingSubject) return;
    setPreviewError(null);
    setGeneratedSubjectPreview(null);
    setPreviewingSubject(true);

    try {
      const bodyContent = extractBodyContent(form.body);
      const normalizedAttachments = Array.isArray(form.attachments)
        ? form.attachments.map((file) => ({
            name: String(file.name || file.filename || '').trim(),
            type: String(file.type || file.contentType || '').trim(),
          }))
        : [];

      const res = await axios.post('/email/subject-preview', {
        body: bodyContent,
        bodyPlainText: form.bodyPlainText,
        ctaText: form.ctaText,
        ctaLink: form.ctaLink,
        fromName: form.fromName,
        fromEmail: form.fromEmail || fromEmailDefault,
        attachments: normalizedAttachments,
        analysis: liveAnalysis || buildFrontendEmailAnalysis({
          ...form,
          fromName: form.fromName || fromEmailDefault || 'Business',
          fromEmail: form.fromEmail || fromEmailDefault || '',
        }),
      });

      if (res.data && res.data.success) {
        setGeneratedSubjectPreview(res.data.subject || 'No suggested subject available.');
      } else {
        setPreviewError(res.data?.error || 'Failed to generate subject preview.');
      }
    } catch (err) {
      setPreviewError(err?.response?.data?.error || err.message || 'Failed to generate subject preview.');
    } finally {
      setPreviewingSubject(false);
    }
  };

  const handlePreviewSelectedSender = async () => {
    if (previewingSender) return;
    setSenderPreviewError(null);
    setSenderPreview(null);
    setPreviewingSender(true);

    try {
      const bodyContent = extractBodyContent(form.body);
      const recipients = [
        ...(form.to ? form.to.split(',').map((value) => value.trim()).filter(Boolean) : []),
        ...(form.bcc ? form.bcc.split(/,|\n/).map((value) => value.trim()).filter(Boolean) : []),
      ];
      const primaryRecipient = recipients[0] || '';
      const payload = {
        subject: form.subject,
        body: bodyContent,
        bodyPlainText: form.bodyPlainText,
        attachments: Array.isArray(form.attachments)
          ? form.attachments.map((file) => ({
              filename: String(file.name || file.filename || '').trim(),
              contentType: String(file.type || file.contentType || '').trim(),
            }))
          : [],
        recipientEmail: primaryRecipient,
        fromEmail: form.fromEmail || fromEmailDefault,
        analysis: liveAnalysis || buildFrontendEmailAnalysis({
          ...form,
          fromName: form.fromName || fromEmailDefault || 'Business',
          fromEmail: form.fromEmail || fromEmailDefault || '',
        }),
      };

      const res = await axios.post('/email/preview-from-email', payload);
      if (res.data?.success) {
        setSenderPreview(res.data.selection || null);
      } else {
        setSenderPreviewError(res.data?.error || 'Failed to preview sender.');
      }
    } catch (err) {
      setSenderPreviewError(err?.response?.data?.error || err.message || 'Failed to preview sender.');
    } finally {
      setPreviewingSender(false);
    }
  };

  const handleBodyImageSelect = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    markDraftDirty();

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      setError('Image size must be less than 5MB.');
      return;
    }

    // Validate file type
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid image file.');
      return;
    }

    // Read file as base64
    const reader = new FileReader();
    reader.onload = (event) => {
      setBodyImage(file);
      setBodyImagePreview(event.target.result);
      setError(null);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveBodyImage = () => {
    markDraftDirty();
    setBodyImage(null);
    setBodyImagePreview(null);
    setBodyImageLink('');
    if (bodyImageInputRef.current) {
      bodyImageInputRef.current.value = '';
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    
    // Validation: at least one recipient
    if (!form.to && !form.bcc) {
      setError('Please provide at least one recipient (To or BCC).');
      return;
    }
    if (subjectMode === 'Manual' && !form.subject.trim()) {
      setError('Subject is required in Manual mode. Please enter a subject or change the subject mode in Settings.');
      return;
    }

    // Validate content: require at least one of: HTML body, plain text, image, or CTA link
    const hasHtmlBody = form.body && form.body.trim().length > 0 && form.body.trim() !== '<p><br></p>';
    const hasPlainTextBody = form.bodyPlainText && form.bodyPlainText.trim().length > 0;
    const hasImage = bodyImage && bodyImagePreview;
    const hasCtaLink = form.ctaLink && form.ctaLink.trim().length > 0;
    
    const hasValidContent = hasHtmlBody || hasPlainTextBody || hasImage || hasCtaLink;

    if (!hasValidContent) {
      setError('Please provide at least one of: email body, plain text, image, or CTA link.');
      return;
    }

    // =====================
    // DETECT PLACEHOLDERS
    // =====================
    const bodyContentForDetection = extractBodyContent(form.body);
    const placeholders = [
      ...detectPlaceholders(form.subject),
      ...(bodyContentForDetection ? detectPlaceholders(bodyContentForDetection) : []),
      ...(form.bodyPlainText ? detectPlaceholders(form.bodyPlainText) : []),
      ...(form.ctaText ? detectPlaceholders(form.ctaText) : []),
      ...(form.ctaLink ? detectPlaceholders(form.ctaLink) : []),
      ...(bodyImageLink ? detectPlaceholders(bodyImageLink) : []),
    ];
    const uniquePlaceholders = [...new Set(placeholders)];

    // If placeholders detected, show confirmation dialog
    if (uniquePlaceholders.length > 0) {
      setDetectedPlaceholders(uniquePlaceholders);
      setShowPlaceholderConfirm(true);
      return; // Wait for user confirmation
    }

    // No placeholders, proceed with send
    await performSend();
  };

  const handleCancelSend = async () => {
    if (!activeJobId || pendingAction === 'cancel' || activeJobState === 'Stopping') return;
    try {
      setPendingAction('cancel');
      setError(null);
      await onJobControl('cancel', activeJobId);
    } catch (err) {
      setError(err.message || 'Failed to cancel sending.');
    } finally {
      setPendingAction((current) => current === 'cancel' ? null : current);
    }
  };

  const handlePauseResumeSend = async (action) => {
    if (!activeJobId || pendingAction) return;
    try {
      setPendingAction(action);
      setError(null);
      await onJobControl(action, activeJobId);
    } catch (err) {
      setError(err?.response?.data?.error || err.message || 'Unable to update sending state.');
    } finally {
      setPendingAction((current) => current === action ? null : current);
    }
  };

  const handleClearComposition = async () => {
    if (!window.confirm('Are you sure you want to clear this email composition? All entered information will be permanently removed.')) return;
    draftDirtyRef.current = true;
    draftClearedRef.current = true;
    latestDraftRef.current = null;
    setForm({
      to: '', bcc: '', replyTo: '', subject: '', fromName: '', fromEmail: '',
      body: '', bodyPlainText: '', ctaText: '', ctaLink: '', attachments: [],
    });
    setAttachmentPreviews([]);
    setBodyImage(null);
    setBodyImagePreview(null);
    setBodyImageLink('');
    setUseHtml(true);
    setUseRawHtml(false);
    setSuccess(null);
    setError(null);
    try { localStorage.removeItem('inboxguaranteed-email-draft'); } catch (_) {}
    draftSaveQueueRef.current = draftSaveQueueRef.current
      .then(async () => {
        await saveCompositionDraftFiles('email', []);
        await axios.delete('/composition/drafts/active/email');
      })
      .catch((error) => {
        console.warn('[EmailCompose] Unable to clear saved email draft:', error?.message || error);
        setError('The composition was cleared locally, but the saved draft could not be deleted from the server.');
      });
  };

  const performSend = async () => {
    if (sending) return;
    setSending(true);
    setCancelled(false);
    setError(null);
    setIpAuthError(null);
    setSuccess(null);
    setDeliveryReport(null);
    setShowPlaceholderConfirm(false);
    let backgroundJobQueued = false;
    
    try {
      // Extract body content if user pasted a full HTML document
      const bodyContent = extractBodyContent(form.body);
      
      // Auto-generate plain text if not provided
      const plainTextVersion = getAutoPlainText(bodyContent, form.bodyPlainText);

      // ⚠️ DO NOT sanitize HTML before sending.  Raw HTML must be preserved
      // exactly as provided to avoid the rendering bugs described in the
      // critical fix documentation.  We'll use `bodyContent` directly.
      const sanitizedHtml = bodyContent; // kept variable name for backwards compatibility

      // CONDITIONAL: If user enabled raw HTML mode, send as-is without template wrapping.
      // Otherwise, wrap in professional email template.
      let fullHtmlDocument;
      
      if (useRawHtml) {
        // Raw HTML mode: Send the user's HTML completely unchanged.
        // The user has pasted a complete document (with <!DOCTYPE>, <html>, <body>, etc.)
        // and we respect it as-is.
        fullHtmlDocument = sanitizedHtml;
        console.log('[EmailCompose] RAW HTML MODE: Sending HTML without template wrapping');
      } else {
        // Rich text mode: Wrap in professional table-based template
        // (same template as before for backward compatibility)
// ✅ PROFESSIONAL EMAIL TEMPLATE: Industry-standard structure
// Uses table-based layout with INLINE CSS ONLY (no <style> blocks)
// Compatible with Gmail, Outlook, Yahoo, iOS Mail, Android Mail
fullHtmlDocument = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="format-detection" content="telephone=no">
  <meta name="format-detection" content="date=no">
  <meta name="format-detection" content="address=no">
  <meta name="format-detection" content="email=no">
  <title>Email</title>
</head>
<body style="margin:0;padding:0;min-width:100%!important;background-color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:16px;line-height:1.6;color:#333333;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%;">
  <!-- Main wrapper table -->
  <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="width:100%;background-color:#ffffff;margin:0;padding:0;border-collapse:collapse;">
    <tbody>
      <tr>
        <td align="center" style="padding:0;margin:0;background-color:#ffffff;">
          <!-- Content wrapper table (600px for optimal width) -->
          <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px;width:100%;margin:0;padding:0;background-color:#ffffff;border-collapse:collapse;">
            <tbody>
              <!-- Header spacer -->
              <tr>
                <td style="padding:0;margin:0;height:0;width:100%;border-collapse:collapse;"></td>
              </tr>
              
              <!-- Main content cell -->
              <tr>
                <td style="padding:24px 16px;margin:0;word-wrap:break-word;word-break:break-word;overflow-wrap:break-word;-webkit-hyphens:auto;-moz-hyphens:auto;hyphens:auto;border-collapse:collapse;text-align:${htmlAlignment};">
                  <!-- Content with inline styles for email clients -->
                  <div style="max-width:600px;width:100%;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;font-size:16px;line-height:1.6;color:#333333;word-wrap:break-word;margin-top:${htmlMarginTop}px;margin-bottom:${htmlMarginBottom}px;">
                    ${sanitizedHtml}
                  </div>
                </td>
              </tr>
              
              <!-- Footer spacer -->
              <tr>
                <td style="padding:0;margin:0;height:0;width:100%;border-collapse:collapse;"></td>
              </tr>
            </tbody>
          </table>
        </td>
      </tr>
    </tbody>
  </table>
</body>
</html>`;
      }


console.log('[EmailCompose] About to build email payload:', {
        useHtml: useHtml,
        useRawHtml: useRawHtml,
        mode: useRawHtml ? 'RAW_HTML_UNMODIFIED' : 'RICH_TEXT_WITH_TEMPLATE',
        quillContent: form.body?.substring(0, 200) || 'EMPTY',
        plainTextProvided: !!form.bodyPlainText,
      });

      // Ensure attachments is always an array
      const attachmentsArray = safeConvertToArray(form.attachments);
      
      console.log('[EmailCompose] performSend() - Attachment Details:', {
        attachmentsType: typeof form.attachments,
        attachmentsIsArray: Array.isArray(form.attachments),
        attachmentsLength: attachmentsArray.length,
        attachmentDetails: attachmentsArray.map(a => ({ name: a.name, size: a.size, type: a.type })),
      });
      
      const emailPayload = {
        to: form.to.split(',').map((s) => s.trim()).filter(Boolean),
        bcc: form.bcc.split(/,|\n/).map((s) => s.trim()).filter(Boolean),
        subject: form.subject,
        subjectMode,
        fromName: form.fromName,
        fromEmail: form.fromEmail,
        fromNameSelectionMode: fromNameSelectionMode || 'Manual',
        replyTo: form.replyTo,
        body: useHtml ? fullHtmlDocument : null,
        bodyPlainText: plainTextVersion,
        ctaText: form.ctaText.trim() || null,
        ctaLink: form.ctaLink.trim() || null,
        attachments: attachmentsArray, // Always pass as array
        bodyImage: bodyImage && bodyImagePreview ? {
          base64: bodyImagePreview,
          filename: bodyImage.name,
          link: bodyImageLink.trim() || null,
        } : null,
        htmlAlignment: htmlAlignment,
        htmlMarginTop: htmlMarginTop,
        htmlMarginBottom: htmlMarginBottom,
        useRawHtmlMode: useRawHtml, // Pass flag to backend to prevent re-wrapping
        analysis: liveAnalysis || buildFrontendEmailAnalysis({
          ...form,
          fromName: form.fromName || fromEmailDefault || 'Business',
          fromEmail: form.fromEmail || fromEmailDefault || '',
        }),
      };
      
      const result = await onSend(emailPayload);
      if (result?.jobId) {
        backgroundJobQueued = true;
      }
      if (result?.cancelled) {
        setCancelled(false);
      }
      if (result && result.preview) {
        setSuccess(`Preview selected sender: ${result.selectedFromName || result.selectedFromEmail || '—'} (${result.selectedFromEmail || '—'})`);
        setDeliveryReport(null);
        setIpAuthError(null);
      } else if (result && result.summary) {
        setDeliveryReport(result.summary);
      }
      if (result && result.success && !result.preview && !result.jobId) {
        setSuccess('Email sent successfully!');
        setIpAuthError(null);
      } else if (result?.success && result.jobId) {
        setSuccess('Email queued for sending.');
        setIpAuthError(null);
      } else if (result && result.error) {
        // partial or complete failure
        let errMsg = result.error;
        const ipAuthDetails = result?.detectedIp || result?.authorizedIps || result?.allowedIps || result?.reason ? {
          detectedIp: result.detectedIp,
          authorizedIps: result.authorizedIps || result.allowedIps,
          reason: result.reason || result.message,
        } : null;

        if (errMsg && typeof errMsg === 'string' && (errMsg.toLowerCase().includes('timeout') || errMsg.toLowerCase().includes('connection'))) {
          errMsg += '. Please verify your SMTP host, port, credentials, and network connectivity (firewall, ISP blocking port 25/587/etc).';
        }
        setError(errMsg);
        setIpAuthError(ipAuthDetails);
        console.error('[EmailCompose] Server indicated failure details:', result);
      } else if (result && (result.detectedIp || result.authorizedIps || result.allowedIps || result.reason)) {
        // Backend returned structured IP authorization / reason details but no `error` string.
        const ipAuthDetails = {
          detectedIp: result.detectedIp,
          authorizedIps: result.authorizedIps || result.allowedIps,
          reason: result.reason || result.message,
        };
        // Show the IP auth UI block; avoid showing a generic message.
        setIpAuthError(ipAuthDetails);
        setError(null);
        console.error('[EmailCompose] IP authorization details received:', result);
      } else {
        // Unknown response shape
        setError('Failed to send email');
        setIpAuthError(null);
        console.error('[EmailCompose] Unexpected response from onSend():', result);
      }
    } catch (err) {
      console.error('[EmailCompose] performSend() caught error:', err);
      const rawMessage = err?.message || 'Failed to send email.';
      const isTimeout = /timeout/i.test(rawMessage);
      const isNetwork = /network error/i.test(rawMessage);
      const userMessage = isTimeout
        ? 'The email send request took longer than expected and timed out. Your message may still have been delivered. Please check send logs or try again if it did not arrive.'
        : isNetwork
          ? 'A network error occurred while sending your email. Please check your connection and try again.'
          : rawMessage;
      setError(userMessage);
    }
    if (!backgroundJobQueued) setSending(false);
  };

  // Apply alignment and spacing to the Quill editor content (.ql-editor)
  useEffect(() => {
    try {
      const quill = quillRef.current?.getEditor && quillRef.current.getEditor();
      if (!quill) return;
      const range = quill.getSelection();
      // If there's no selection, apply as editor-wide default (affects typing and wrapper)
      if (!range || range.length === 0) {
        const editorRoot = quill.root;
        if (editorRoot) {
          editorRoot.style.textAlign = htmlAlignment;
          editorRoot.style.marginTop = `${htmlMarginTop}px`;
          editorRoot.style.marginBottom = `${htmlMarginBottom}px`;
        }
      }
      // If there is a selection we do not override here — selection-based handlers apply styles.
    } catch (err) {
      // non-fatal
    }
  }, [htmlAlignment, htmlMarginTop, htmlMarginBottom, useHtml]);

  // Apply alignment to selected text or whole editor when nothing selected
  const applyAlignment = (align) => {
    setHtmlAlignment(align);
    try {
      const quill = quillRef.current?.getEditor && quillRef.current.getEditor();
      if (!quill) return;
      
      const range = quill.getSelection();
      if (range && range.length > 0) {
        // Get all lines in selection
        const lines = quill.getLines(range.index, range.length);
        
        // Apply alignment format to EACH line individually
        lines.forEach((line) => {
          const lineIndex = quill.getIndex(line);
          const lineLength = line.length();
          
          // Remove any existing alignment first
          quill.removeFormat(lineIndex, lineLength, 'align');
          
          // Now apply the new alignment
          quill.formatText(lineIndex, lineLength, 'align', align);
          
          // Also apply to the line element's DOM directly for immediate visual feedback
          if (line.domNode) {
            line.domNode.style.textAlign = align;
            // Update div wrapper if it exists
            const parentDiv = line.domNode.parentElement;
            if (parentDiv && parentDiv.style) {
              parentDiv.style.textAlign = align;
            }
          }
        });
        
        // Force Quill to update and sync HTML
        setTimeout(() => {
          setForm((prev) => ({ ...prev, body: quill.root.innerHTML }));
        }, 0);
      } else {
        const editorRoot = quill.root;
        if (editorRoot) {
          editorRoot.style.textAlign = align;
        }
      }
    } catch (err) {
      console.error('Error applying alignment:', err);
    }
  };

  // Apply top/bottom margins to selected lines or whole editor when nothing selected
  const applyMargins = (top, bottom) => {
    setHtmlMarginTop(top);
    setHtmlMarginBottom(bottom);
    try {
      const quill = quillRef.current?.getEditor && quillRef.current.getEditor();
      if (!quill) return;
      const range = quill.getSelection();
      if (range && range.length > 0) {
        const lines = quill.getLines(range.index, range.length);
        lines.forEach((line) => {
          if (line && line.domNode) {
            line.domNode.style.marginTop = `${top}px`;
            line.domNode.style.marginBottom = `${bottom}px`;
          }
        });
        // Sync edited HTML back to form state so sent HTML contains the margin styles
        setForm((prev) => ({ ...prev, body: quill.root.innerHTML }));
      } else {
        const editorRoot = quill.root;
        if (editorRoot) {
          editorRoot.style.marginTop = `${top}px`;
          editorRoot.style.marginBottom = `${bottom}px`;
        }
      }
    } catch (err) {
      // ignore
    }
  };

  const operationState = activeJobState === 'Partially Cancelled'
    ? 'Cancelled'
    : activeJobId && (!activeJobState || activeJobState === 'Ready')
      ? 'Sending'
      : activeJobState || 'Ready';
  const terminalOperation = ['Ready', 'Cancelled', 'Completed', 'Failed'].includes(operationState);
  const operationInProgress = Boolean(activeJobId) && !terminalOperation;
  const sendDisabled = sending || operationInProgress;

  return (
    <div className="bg-white rounded-lg shadow overflow-hidden">
      {/* Header */}
      <div className="bg-gradient-to-r from-blue-600 to-blue-700 px-4 sm:px-6 py-4 sm:py-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <h2 className="text-xl sm:text-2xl font-bold text-white">Compose Email</h2>
          <button 
            type="button"
            onClick={onOpenSettings}
            className="w-full sm:w-auto px-4 py-2 bg-white text-blue-600 rounded-lg font-medium hover:bg-gray-100 transition text-sm sm:text-base"
          >
            ⚙️ Settings
          </button>
        </div>
      </div>

      {/* Form Content */}
      <form onSubmit={handleSubmit} onChangeCapture={markDraftDirty} className="p-4 sm:p-6 space-y-4">
        {/* Recipients Section */}
        <div className="space-y-4">
          <h3 className="text-sm font-semibold text-gray-800">Recipients</h3>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs sm:text-sm font-medium text-gray-700 mb-1">To</label>
              <input
                type="text"
                name="to"
                value={form.to}
                onChange={handleChange}
                className="border border-gray-300 p-3 w-full rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                placeholder="recipient@example.com"
              />
              <p className="text-xs text-gray-500 mt-1">Use commas to separate multiple recipients</p>
            </div>
            <div>
              <label className="block text-xs sm:text-sm font-medium text-gray-700 mb-1">BCC</label>
              <textarea
                name="bcc"
                value={form.bcc}
                onChange={handleChange}
                className="border border-gray-300 p-3 w-full min-h-[60px] rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
                placeholder="bcc@example.com"
              />
              <p className="text-xs text-gray-500 mt-1">Use commas or newlines</p>
            </div>
          </div>
        </div>

        {/* Sender Section */}
        <div className="border-t border-gray-200 pt-4 space-y-4">
          <h3 className="text-sm font-semibold text-gray-800">From</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <input
              type="text"
              name="fromName"
              value={form.fromName}
              onChange={handleChange}
              className="border border-gray-300 p-3 w-full rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
              placeholder="Your Name"
            />
            <input
              type="email"
              name="fromEmail"
              value={form.fromEmail}
              onChange={handleChange}
              className="border border-gray-300 p-3 w-full rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
              placeholder="your@email.com"
              required
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handlePreviewSelectedSender}
              disabled={previewingSender}
              className="px-3 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition text-sm"
            >
              {previewingSender ? 'Previewing…' : 'Preview Selected Sender'}
            </button>
            <span className="text-xs text-gray-500">Uses the backend selection rules for the current content.</span>
          </div>
          {senderPreview && (
            <div className="rounded border border-indigo-200 bg-indigo-50 p-3 text-sm text-indigo-800">
              <div className="font-semibold">Selected sender</div>
              <div>{senderPreview.fromName || 'Business'} &lt;{senderPreview.fromEmail || '—'}&gt;</div>
              <div className="text-xs mt-1">{senderPreview.selectionReason || ''}</div>
            </div>
          )}
          {senderPreviewError && (
            <div className="rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">{senderPreviewError}</div>
          )}
          <input
            type="text"
            name="replyTo"
            value={form.replyTo}
            onChange={handleChange}
            className="border border-gray-300 p-3 w-full rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
            placeholder="reply@example.com (optional)"
          />
        </div>

        {/* Subject Section */}
        <div className="border-t border-gray-200 pt-4 space-y-4">
          <h3 className="text-sm font-semibold text-gray-800">Subject</h3>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              name="subject"
              value={form.subject}
              onChange={handleChange}
              className="border border-gray-300 p-3 flex-1 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm"
              placeholder="Email subject"
            />
            <button
              type="button"
              onClick={() => openPlaceholderModal('subject')}
              className="px-4 py-3 bg-green-600 text-white rounded-lg hover:bg-green-700 transition font-medium whitespace-nowrap text-sm"
              title="Insert placeholder in subject"
            >
              📝 Placeholder
            </button>
            <button
              type="button"
              onClick={handlePreviewSubject}
              disabled={previewingSubject}
              className="px-4 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition font-medium whitespace-nowrap text-sm"
              title="Preview generated subject"
            >
              {previewingSubject ? 'Previewing…' : 'Preview Subject'}
            </button>
          </div>
          {generatedSubjectPreview && (
            <div className="mt-3 rounded border border-blue-200 bg-blue-50 p-3 text-sm text-gray-800">
              <div className="font-semibold text-blue-700">Suggested subject</div>
              <div className="mt-1">{generatedSubjectPreview}</div>
            </div>
          )}
          {previewError && (
            <div className="mt-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
              {previewError}
            </div>
          )}
        </div>

        {/* Info: Multipart/Alternative Email Format */}
        <div className="bg-green-50 border border-green-200 p-3 rounded text-sm text-green-900">
          <strong>✉️ Multipart Email:</strong> Emails are sent with both HTML and plain text versions. Recipients' email clients will automatically display the best version.
        </div>

        {/* HTML Editor Section */}
        <div>
          <div className="mb-3 flex gap-2 items-center">
            <div className="flex-1">
              <label className="block text-sm font-semibold mb-1">📧 Email as HTML</label>
              <div className="text-sm text-black bg-gray-50 p-2 rounded border border-gray-200">
                <strong>💡 Tip:</strong> Use the formatting buttons to style your email, OR paste complete HTML documents directly.
              </div>
            </div>
            <button
              type="button"
              onClick={() => openPlaceholderModal('body')}
              className="px-3 py-2 bg-green-600 text-white rounded hover:bg-green-700 whitespace-nowrap h-fit"
              title="Insert placeholder in HTML body"
            >
              + Placeholder
            </button>
          </div>
          <div className="mb-3 flex items-center gap-3 justify-between">
            <div className="flex items-center gap-3">
              <input id="useHtml" type="checkbox" checked={useHtml} onChange={(e) => setUseHtml(e.target.checked)} className="h-4 w-4" />
              <label htmlFor="useHtml" className="text-sm font-semibold">Use HTML body (optional)</label>
            </div>
            {!useHtml && <div className="text-sm text-gray-500">HTML disabled — sending plain text only.</div>}
          </div>
          
          {/* ✅ NEW: Raw HTML Mode Toggle */}
          {useHtml && (
            <div className="mb-3 p-3 bg-blue-50 rounded border border-blue-200 flex items-center gap-2">
              <input
                id="useRawHtml"
                type="checkbox"
                checked={useRawHtml}
                onChange={(e) => setUseRawHtml(e.target.checked)}
                className="h-4 w-4"
              />
              <label htmlFor="useRawHtml" className="text-sm font-semibold text-blue-900">
                📋 Paste Raw HTML (paste complete documents without Rich Text formatting)
              </label>
            </div>
          )}
          
          {/* Alignment & Spacing Controls - HIDDEN in raw HTML mode */}
          {useHtml && !useRawHtml && (
            <div className="mb-3 p-3 bg-gray-50 rounded border border-gray-200 flex gap-4 items-end flex-wrap">
              <div>
                <label className="text-xs font-semibold text-gray-600 block mb-2">📍 Alignment:</label>
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => applyAlignment('left')}
                    className={`px-3 py-1 text-sm border rounded font-medium transition ${
                      htmlAlignment === 'left' ? 'bg-blue-500 text-white border-blue-500' : 'hover:bg-blue-50'
                    }`}
                    title="Align Left"
                  >
                    ⬅️ Left
                  </button>
                  <button
                    type="button"
                    onClick={() => applyAlignment('center')}
                    className={`px-3 py-1 text-sm border rounded font-medium transition ${
                      htmlAlignment === 'center' ? 'bg-blue-500 text-white border-blue-500' : 'hover:bg-blue-50'
                    }`}
                    title="Align Center"
                  >
                    ⬆️⬇️ Center
                  </button>
                  <button
                    type="button"
                    onClick={() => applyAlignment('right')}
                    className={`px-3 py-1 text-sm border rounded font-medium transition ${
                      htmlAlignment === 'right' ? 'bg-blue-500 text-white border-blue-500' : 'hover:bg-blue-50'
                    }`}
                    title="Align Right"
                  >
                    ➡️ Right
                  </button>
                </div>
              </div>
              
              <div>
                <label className="text-xs font-semibold text-gray-600 block mb-2">📏 Top Margin:</label>
                <select 
                  value={htmlMarginTop} 
                  onChange={(e) => applyMargins(Number(e.target.value), htmlMarginBottom)}
                  className="px-2 py-1 text-sm border rounded"
                >
                  <option value="0">None (0px)</option>
                  <option value="8">Extra Small (8px)</option>
                  <option value="16">Small (16px)</option>
                  <option value="24">Medium (24px)</option>
                  <option value="32">Large (32px)</option>
                </select>
              </div>
              
              <div>
                <label className="text-xs font-semibold text-gray-600 block mb-2">📏 Bottom Margin:</label>
                <select 
                  value={htmlMarginBottom}
                  onChange={(e) => applyMargins(htmlMarginTop, Number(e.target.value))}
                  className="px-2 py-1 text-sm border rounded"
                >
                  <option value="0">None (0px)</option>
                  <option value="8">Extra Small (8px)</option>
                  <option value="16">Small (16px)</option>
                  <option value="24">Medium (24px)</option>
                  <option value="32">Large (32px)</option>
                </select>
              </div>
            </div>
          )}
          
          {/* ✅ Raw HTML Textarea (if user selected raw mode) */}
          {useHtml && useRawHtml && (
            <textarea
              name="bodyRawHtml"
              value={form.body}
              onChange={(e) => {
                markDraftDirty();
                setForm((prev) => ({ ...prev, body: e.target.value }));
              }}
              className="border p-2 w-full min-h-[200px] font-mono text-sm mb-3"
              placeholder="Paste complete HTML documents here (including <!DOCTYPE>, <html>, <body> tags). Raw HTML will be sent without modification."
            />
          )}
          
          {/* Rich Text Editor (if user did NOT select raw mode) */}
          {useHtml && !useRawHtml && (
            <ReactQuill
              ref={quillRef}
              value={form.body}
              onChange={(value) => {
                markDraftDirty();
                setForm((prev) => ({ ...prev, body: value }));
              }}
              theme="snow"
              className="bg-white"
              style={{ minHeight: 120 }}
              readOnly={!useHtml}
              modules={useHtml ? undefined : { toolbar: false }}
            />
          )}
        </div>

        {/* Call-to-Action (CTA) Section */}
        <div className="border-t pt-4">
          {/* CTA Text Field */}
          <div className="mb-4 pb-4 border-b">
            <div className="mb-3 flex gap-2 items-end">
              <div className="flex-1">
                <label className="block text-sm font-semibold mb-1">📝 CTA Text (Optional)</label>
                <div className="text-sm text-purple-600 bg-purple-50 p-2 rounded border border-purple-200 mb-2">
                  <strong>💡 Usage:</strong> The text displayed on the CTA button/link (e.g., "Click Here", "Learn More", "Claim Offer"). Supports placeholders like {`{RECIPIENT_NAME}`}.
                </div>
              </div>
              <button
                type="button"
                onClick={() => openPlaceholderModal('ctaText')}
                className="px-3 py-2 bg-green-600 text-white rounded hover:bg-green-700 whitespace-nowrap h-fit"
                title="Insert placeholder in CTA text"
              >
                + Placeholder
              </button>
            </div>
            <input
              type="text"
              name="ctaText"
              value={form.ctaText}
              onChange={handleChange}
              className="border p-2 w-full rounded"
              placeholder="e.g., Click Here | Learn More | Claim Your Offer | {RECIPIENT_NAME}, Join Now"
            />
            <p className="text-xs text-gray-500 mt-2">
              Examples: Click Here | Learn More | Claim Offer | Join {`{RECIPIENT_NAME}`}
            </p>
          </div>

          {/* CTA Link Field */}
          <div className="mb-3 flex gap-2 items-end">
            <div className="flex-1">
              <label className="block text-sm font-semibold mb-1">🔗 CTA Link (Optional)</label>
              <div className="text-sm text-blue-600 bg-blue-50 p-2 rounded border border-blue-200 mb-2">
                <strong>💡 Usage:</strong> The URL that the CTA text links to. Supports placeholders like {`{RECIPIENT_EMAIL}`}.
              </div>
            </div>
            <button
              type="button"
              onClick={() => openPlaceholderModal('ctaLink')}
              className="px-3 py-2 bg-green-600 text-white rounded hover:bg-green-700 whitespace-nowrap h-fit"
              title="Insert placeholder in CTA link"
            >
              + Placeholder
            </button>
          </div>
          <input
            type="text"
            name="ctaLink"
            value={form.ctaLink}
            onChange={handleChange}
            className="border p-2 w-full rounded"
            placeholder="https://example.com/page or https://example.com/user/[RECIPIENT_EMAIL]"
          />
          <p className="text-xs text-gray-500 mt-2">
            Examples: https://example.com/offer | https://example.com/user/{`{RECIPIENT_EMAIL}`} | https://example.com/code/{`{RANDOM_CODE}`}
          </p>
        </div>

        {/* Preview removed — previews disabled in this UI. */}
        <div className="mb-4 text-sm text-gray-500">Preview panes removed. Emails will be sent with the selected HTML/plain text content.</div>
        <input
          type="file"
          name="attachments"
          multiple
          onChange={handleChange}
          className="border p-2 w-full"
          ref={fileInputRef}
        />
        <p className="text-xs text-gray-500 mt-2 mb-3">
          💡 <strong>Attachment Placeholders:</strong> Examples: <code className="bg-gray-100 px-1">invoice_{`{RECIPIENT_EMAIL}`}.pdf</code> | <code className="bg-gray-100 px-1">report_{`{CURRENT_DATE}`}_{`{RECIPIENT_NAME}`}.docx</code> | <code className="bg-gray-100 px-1">statement_{`{RECIPIENT_DOMAIN}`}.pdf</code>
        </p>
        {attachmentPreviews.length > 0 && (
          <div className="mt-2">
            <div className="font-semibold text-xs text-gray-500 mb-1">Attachment Preview:</div>
            <div className="flex gap-4 flex-wrap">
              {attachmentPreviews.map((file, idx) => (
                <div key={idx} className="border rounded p-2 bg-gray-50 flex flex-col items-center">
                  {file.type === 'image' ? (
                    <img src={file.url} alt={file.name} className="max-h-24 max-w-xs mb-1" />
                  ) : file.type === 'pdf' ? (
                    <object data={file.url} type="application/pdf" width="120" height="160">
                      <a href={file.url} target="_blank" rel="noopener noreferrer">{file.name}</a>
                    </object>
                  ) : (
                    <span>{file.name}</span>
                  )}
                  {/* rename input */}
                  <input
                    type="text"
                    value={file.name}
                    onChange={(e) => handleRenameAttachment(idx, e.target.value)}
                    className="mt-1 text-xs border-b border-gray-300 focus:outline-none focus:border-gray-500"
                  />

                  {/* remove attachment button */}
                  <button
                    type="button"
                    onClick={() => handleRemoveAttachment(idx)}
                    className="mt-2 px-2 py-1 bg-red-600 text-white rounded text-xs flex items-center gap-1"
                    title="Remove attachment"
                  >
                    <FiTrash2 size={14} /> Remove
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Image in Email Body */}
        <div className="border-t pt-4 mt-4">
          <label className="block font-semibold text-gray-700 mb-2">
            <FiImage className="inline mr-2" /> Image in Email Body (Optional)
          </label>
          <p className="text-sm text-gray-600 mb-3">Add an image directly in your email message. The image will appear within the email body, not as an attachment.</p>
          
          {!bodyImagePreview ? (
            <button
              type="button"
              onClick={() => bodyImageInputRef.current?.click()}
              className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700 transition"
            >
              + Upload Image
            </button>
          ) : (
            <div className="space-y-3">
              <div className="border rounded-lg p-3 bg-gray-50">
                <img src={bodyImagePreview} alt="Body image preview" className="max-h-48 max-w-xs mx-auto rounded" />
                <p className="text-xs text-gray-600 mt-2 text-center">{bodyImage?.name}</p>
              </div>
              
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  <FiLink className="inline mr-1" /> Image Link (Optional)
                </label>
                <input
                  type="text"
                  value={bodyImageLink}
                  onChange={(e) => setBodyImageLink(e.target.value)}
                  placeholder="https://example.com (leave blank if no link)"
                  className="border p-2 w-full rounded text-sm"
                />
                <p className="text-xs text-gray-500 mt-1">When a link is provided, clicking the image will open this URL.</p>
              </div>
              
              <button
                type="button"
                onClick={handleRemoveBodyImage}
                className="px-3 py-1 bg-red-600 text-white rounded hover:bg-red-700 transition text-sm flex items-center gap-1"
              >
                <FiTrash2 size={14} /> Remove Image
              </button>
            </div>
          )}
          
          <input
            type="file"
            ref={bodyImageInputRef}
            onChange={handleBodyImageSelect}
            accept="image/*"
            className="hidden"
          />
        </div>

        {error && <div className="text-red-600">{error}</div>}
        {ipAuthError && (
          <div className="mt-4 p-4 border border-red-300 rounded-lg bg-red-50 text-sm text-red-900">
            <div className="font-semibold text-red-800 mb-2">IP Authorization Failed</div>
            <p>Your request could not be processed because your current public IP address is not authorized to send emails.</p>
            {ipAuthError.detectedIp && (
              <div className="mt-3">
                <p className="font-semibold">Detected Public IP</p>
                <div className="font-mono bg-white p-2 rounded border border-red-200 mt-1">{ipAuthError.detectedIp}</div>
              </div>
            )}
            {ipAuthError.authorizedIps && Array.isArray(ipAuthError.authorizedIps) && ipAuthError.authorizedIps.length > 0 && (
              <div className="mt-3">
                <p className="font-semibold">Authorized IP Addresses</p>
                <ul className="list-disc list-inside mt-1 space-y-1 text-gray-800">
                  {ipAuthError.authorizedIps.map((item, idx) => (
                    <li key={idx} className="font-mono">{item}</li>
                  ))}
                </ul>
              </div>
            )}
            <div className="mt-3">
              <p className="font-semibold">How to Resolve</p>
              <p>
                Your current IP address is not included in the list of authorized IP addresses. Add <span className="font-mono">{ipAuthError.detectedIp}</span> to your authorized IP list in your account settings, or ask your administrator to add it, then try sending again.
              </p>
            </div>
          </div>
        )}
        {cancelled && !error && <div className="text-orange-600">This operation has stopped sending and this operation has been canceled.</div>}
        {success && <div className="text-green-600">{success}</div>}
        {deliveryReport && (
          <div className="mt-4 p-4 border rounded-lg bg-gray-50">
            <h3 className="text-lg font-semibold mb-2">Email Operation Complete</h3>
            <p className="text-sm">Total Emails Processed: <strong>{deliveryReport.total}</strong></p>
            <p className="text-sm text-green-700">Accepted by SMTP: <strong>{deliveryReport.successful}</strong></p>
            <p className="text-sm text-red-700">Failed: <strong>{deliveryReport.failed}</strong></p>
          </div>
        )}
        
        {/* Placeholder Confirmation Dialog */}
        {showPlaceholderConfirm && (
          <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
            <div className="bg-white rounded-lg shadow-lg p-6 max-w-md w-full mx-4">
              <h3 className="text-xl font-bold mb-4 text-black">✨ Personalization Detected</h3>
              <p className="text-gray-700 mb-4">
                Your email contains <strong>{detectedPlaceholders.length}</strong> placeholder(s) that will be automatically replaced for each recipient:
              </p>
              <div className="bg-gray-50 border border-gray-200 rounded p-3 mb-4">
                <div className="space-y-1">
                  {detectedPlaceholders.map((placeholder, idx) => (
                    <div key={idx} className="text-sm font-mono text-black">
                      {placeholder}
                    </div>
                  ))}
                </div>
              </div>
              <div className="bg-green-50 border border-green-200 rounded p-3 mb-4">
                <p className="text-sm text-green-900">
                  ✓ Each recipient will receive an <strong>individually personalized</strong> email with their specific values.
                </p>
                <p className="text-sm text-green-900 mt-2">
                  Example: "{detectedPlaceholders[0]}" will be replaced with the recipient's actual value.
                </p>
              </div>
              <div className="flex gap-3">
                <button
                  type="button"
                  onClick={() => setShowPlaceholderConfirm(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 rounded text-gray-700 hover:bg-gray-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={performSend}
                  className="flex-1 px-4 py-2 bg-black text-white rounded hover:bg-gray-800 disabled:opacity-60"
                  disabled={sending}
                >
                  {sending ? 'Sending...' : 'Send Personalized Emails'}
                </button>
              </div>
            </div>
          </div>
        )}
        
        <div className="flex gap-3">
          <button
            type="submit"
            className="bg-black text-white px-4 py-2 rounded disabled:opacity-60"
            disabled={sendDisabled}
          >
            {operationState === 'Stopping' ? 'Stopping...' : operationState === 'Pausing' ? 'Pausing...' : operationState === 'Resuming' ? 'Resuming...' : sendDisabled ? 'Sending...' : 'Send Email'}
          </button>
          <button
            type="button"
            onClick={handleClearComposition}
            className="bg-white border border-gray-300 text-gray-700 px-4 py-2 rounded hover:bg-gray-50"
          >
            Clear
          </button>
          {operationInProgress && (
            <>
              {operationState === 'Sending' && (
                <button
                  type="button"
                  onClick={() => handlePauseResumeSend('pause')}
                  className="border border-gray-400 bg-white text-gray-800 px-4 py-2 rounded hover:bg-gray-50"
                  disabled={pendingAction !== null}
                >
                  Pause
                </button>
              )}
              {operationState === 'Pausing' && (
                <button type="button" disabled className="border border-gray-400 bg-white text-gray-800 px-4 py-2 rounded disabled:opacity-60">
                  Pausing...
                </button>
              )}
              {operationState === 'Paused' && (
                <button
                  type="button"
                  onClick={() => handlePauseResumeSend('resume')}
                  className="border border-gray-400 bg-white text-gray-800 px-4 py-2 rounded hover:bg-gray-50"
                  disabled={pendingAction !== null}
                >
                  Continue
                </button>
              )}
              {operationState === 'Resuming' && (
                <button type="button" disabled className="border border-gray-400 bg-white text-gray-800 px-4 py-2 rounded disabled:opacity-60">
                  Pause
                </button>
              )}
              {operationState === 'Stopping' && (
                <>
                  <button type="button" disabled className="border border-gray-400 bg-white text-gray-800 px-4 py-2 rounded disabled:opacity-60">
                    Pause
                  </button>
                  <button type="button" disabled className="border border-gray-400 bg-white text-gray-800 px-4 py-2 rounded disabled:opacity-60">
                    Continue
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={handleCancelSend}
                className="bg-red-600 text-white px-4 py-2 rounded hover:bg-red-700"
                disabled={operationState === 'Stopping' || pendingAction === 'cancel'}
              >
                {operationState === 'Stopping' ? 'Stopping...' : 'Stop'}
              </button>
            </>
          )}
        </div>
      </form>

      {/* Placeholder Insert Modal */}
      {showPlaceholderModal && (
        <PlaceholderInsertModal
          onInsert={handleInsertPlaceholder}
          onClose={() => setShowPlaceholderModal(false)}
        />
      )}
    </div>
  );
}



