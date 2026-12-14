import { useState, useMemo } from 'react';

const defaultPlaceholders = [
  { placeholder: '{RECIPIENT_NUMBER}', label: 'Recipient Phone Number', example: '+15551234567', category: 'Recipient Data' },
  { placeholder: '{RECIPIENT_NAME}', label: 'Recipient Name', example: 'Customer', category: 'Recipient Data' },
  { placeholder: '{CURRENT_DATE}', label: 'Current Date', example: '2/20/2026', category: 'Date & Time' },
  { placeholder: '{CURRENT_TIME}', label: 'Current Time', example: '2:30 PM', category: 'Date & Time' },
  { placeholder: '{CURRENT_DATE_ISO}', label: 'Current Date (ISO)', example: '2026-02-20', category: 'Date & Time' },
  { placeholder: '{CURRENT_YEAR}', label: 'Current Year', example: '2026', category: 'Date & Time' },
  { placeholder: '{CURRENT_MONTH}', label: 'Current Month', example: 'February', category: 'Date & Time' },
  { placeholder: '{CURRENT_DAY}', label: 'Current Day', example: '20', category: 'Date & Time' },
  { placeholder: '{CURRENT_DAY_OF_WEEK}', label: 'Current Day of Week', example: 'Friday', category: 'Date & Time' },
  { placeholder: '{RANDOM_NUMBER10}', label: 'Random 10-Digit Number', example: '1234567890', category: 'Generated Data' },
  { placeholder: '{RANDOM_STRING}', label: 'Random String', example: 'aB3xYz9', category: 'Generated Data' },
  { placeholder: '{RANDOM_MD5}', label: 'Random MD5 Hash', example: '5d41402abc4b2a76b9719d911017c592', category: 'Generated Data' },
  { placeholder: '{RANDOM_PATH}', label: 'Random Path', example: '/path/to/resource', category: 'Generated Data' },
  { placeholder: '{RANDLINK}', label: 'Random Link', example: 'https://example.com/track/abc123xyz', category: 'Generated Data' },
  { placeholder: '{FAKE_COMPANY}', label: 'Fake Company Name', example: 'TechNova Solutions', category: 'Fake Company Data' },
  { placeholder: '{FAKE_COMPANY_EMAIL}', label: 'Fake Company Email', example: 'contact@technova.com', category: 'Fake Company Data' },
  { placeholder: '{FAKE_COMPANY_EMAIL_AND_FULLNAME}', label: 'Fake Company Email and Full Name', example: 'John Smith <contact@technova.com>', category: 'Fake Company Data' },
];

export default function SmsPlaceholderInsertModal({ placeholders: placeholderCategories = null, onInsert, onClose }) {
  const [searchTerm, setSearchTerm] = useState('');

  const placeholders = useMemo(() => {
    if (placeholderCategories && typeof placeholderCategories === 'object' && Object.keys(placeholderCategories).length > 0) {
      return Object.entries(placeholderCategories).flatMap(([categoryKey, items]) => (
        (items || []).map((item) => ({ ...item, category: item.category || categoryKey }))
      ));
    }
    return defaultPlaceholders;
  }, [placeholderCategories]);

  const categories = useMemo(() => [...new Set(placeholders.map((p) => p.category))], [placeholders]);

  const filtered = placeholders.filter((item) => {
    const term = searchTerm.trim().toLowerCase();
    return (
      item.placeholder.toLowerCase().includes(term) ||
      item.label.toLowerCase().includes(term) ||
      item.category.toLowerCase().includes(term)
    );
  });

  const grouped = categories.reduce((acc, category) => {
    const items = filtered.filter((item) => item.category === category);
    if (items.length > 0) acc[category] = items;
    return acc;
  }, {});

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="bg-white rounded-lg shadow-lg max-w-3xl w-full mx-4 max-h-[calc(100vh-120px)] overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 flex justify-between items-center">
          <div>
            <h2 className="text-lg font-bold">SMS Placeholders</h2>
            <p className="text-xs text-gray-500 mt-1">Insert dynamic SMS merge tags into your message.</p>
          </div>
          <button onClick={onClose} className="text-gray-500 hover:text-gray-700 text-xl">✕</button>
        </div>
        <div className="px-6 py-4 space-y-4 overflow-auto max-h-[calc(100vh-160px)]">
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search placeholders..."
            className="w-full px-3 py-2 border border-gray-300 rounded focus:outline-none focus:border-blue-500"
          />
          {Object.entries(grouped).length > 0 ? (
            Object.entries(grouped).map(([category, items]) => (
              <div key={category} className="space-y-2">
                <h3 className="text-sm font-semibold text-gray-600">{category}</h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {items.map((item) => (
                    <button
                      key={item.placeholder}
                      type="button"
                      onClick={() => onInsert(item.placeholder)}
                      className="w-full text-left p-3 border border-gray-200 rounded-lg hover:border-blue-500 hover:bg-blue-50 transition"
                    >
                      <div className="font-mono font-bold text-blue-700">{item.placeholder}</div>
                      <div className="text-xs text-gray-500">{item.label}</div>
                      <div className="text-xs text-gray-400 mt-1">Example: {item.example}</div>
                    </button>
                  ))}
                </div>
              </div>
            ))
          ) : (
            <div className="text-center text-gray-500 py-8">No placeholders found.</div>
          )}
        </div>
        <div className="px-6 py-4 border-t border-gray-200 flex justify-end">
          <button type="button" onClick={onClose} className="px-4 py-2 bg-gray-100 rounded-lg hover:bg-gray-200">Close</button>
        </div>
      </div>
    </div>
  );
}
