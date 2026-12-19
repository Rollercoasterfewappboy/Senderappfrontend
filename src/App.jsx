import EmailDashboard from './pages/user/EmailDashboard';
import SmsDashboard from './pages/user/SmsDashboard';

import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { useState, useEffect, useRef } from 'react'
import axios from './utils/apiClient'
import AuthLayout from './components/layouts/AuthLayout'
import DashboardLayout from './components/layouts/DashboardLayout'
import GlobalAdminLayout from './components/layouts/GlobalAdminLayout'
import Login from './pages/auth/Login'
import EmailConfirm from './pages/auth/EmailConfirm'
import Dashboard from './pages/user/Dashboard'
import SendingIpSettings from './pages/user/SendingIpSettings'
import EmailSorterDashboard from './pages/user/EmailSorterDashboard'
import EmailVerifierDashboard from './pages/user/EmailVerifierDashboard'
import ProfileLicenses from './pages/user/ProfileLicenses'
import SenderLicenseGate from './components/common/SenderLicenseGate'
// Profile & Items removed
// AddItem removed
// Tickets & EscrowTickets removed
import Notepad from './pages/user/Notepad'
// Notifications removed
import GlobalAdminLogin from './pages/global-admin/GlobalAdminLogin'
import GlobalAdminDashboard from './pages/global-admin/GlobalAdminDashboard'
import ProtectedRoute from './components/common/ProtectedRoute'
// NotificationSystem removed
import LoadingSpinner from './components/common/LoadingSpinner'
import toast from 'react-hot-toast'
import AdBanner from './components/common/AdBanner'
import { API_URL, CENTRAL_AUTH_URL, isElectronRuntime } from './utils/backendConfig'

async function requestCentralAuth(path, body, token) {
  const requestBody = JSON.stringify(body);
  if (window.location.protocol === 'file:' && window.electronAPI?.centralAuthRequest) {
    const response = await window.electronAPI.centralAuthRequest({
      path,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: requestBody,
    });
    return {
      ok: response.ok,
      json: async () => JSON.parse(response.body || '{}'),
    };
  }
  return fetch(`${CENTRAL_AUTH_URL}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: requestBody,
  });
}

// Electron configuration
import { getAxiosConfig } from './utils/electronConfig'

// Configure axios for Electron or web environment
const axiosConfig = getAxiosConfig()
axios.defaults.timeout = axiosConfig.timeout
axios.defaults.withCredentials = axiosConfig.withCredentials

if (!axios.defaults.baseURL) {
  axios.defaults.baseURL = axiosConfig.baseURL || ''
}

// Handle expired tokens globally
axios.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      const currentPath = window.location.pathname
      if (
        !currentPath.includes('/login') &&
        !currentPath.includes('/register') &&
        !currentPath.includes('/global-admin-login')
      ) {
        localStorage.removeItem('token')
        localStorage.removeItem('globalAdminToken')
        delete axios.defaults.headers.common['Authorization']
        toast.error('Session expired. Please login again.')
        if (isElectronRuntime()) {
          window.location.hash = '#/login'
        } else {
          window.location.assign('/login')
        }
      }
    }
    return Promise.reject(error)
  }
)

function App() {
  const [user, setUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const appInitializationRef = useRef(false)
  useEffect(() => {
    if (!isElectronRuntime()) {
      if (!localStorage.getItem('token')) return undefined;
      const interval = window.setInterval(async () => {
        try {
          const heartbeat = await axios.post('/api/auth/session/heartbeat', { sessionId: localStorage.getItem('sessionId') });
          if (heartbeat.data?.token) {
            localStorage.setItem('token', heartbeat.data.token);
            axios.defaults.headers.common['Authorization'] = `Bearer ${heartbeat.data.token}`;
          }
        } catch {}
      }, 2 * 60 * 1000);
      return () => window.clearInterval(interval);
    }
    const interval = window.setInterval(async () => {
      try {
        const stored = await window.electronAPI?.loadCentralSession?.();
        if (!stored?.token || !stored?.sessionId) return;
        const heartbeat = await requestCentralAuth(
          '/api/auth/session/heartbeat',
          { sessionId: stored.sessionId },
          stored.token,
        );
        if (heartbeat.ok) {
          const refreshed = await heartbeat.json();
          if (refreshed.token) {
            await window.electronAPI.storeCentralSession({
              ...stored,
              token: refreshed.token,
            });
            localStorage.setItem('token', refreshed.token);
          }
        }
      } catch {}
    }, 2 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, []);
  const [isGlobalAdmin, setIsGlobalAdmin] = useState(false)
  const location = useLocation()

  useEffect(() => {
    if (appInitializationRef.current) return;
    appInitializationRef.current = true;
    initializeApp()
  }, [])

  // additional state and effects removed (notifications, ads etc)

  const initializeApp = async () => {
    try {
      await checkAuthStatus()
    } catch (error) {
      console.error('[App] Failed to initialize app:', error)
      setLoading(false)
    }
  }

  const checkAuthStatus = async () => {
    try {
      const globalAdminToken = localStorage.getItem('globalAdminToken')
      let userToken = localStorage.getItem('token')

      if (isElectronRuntime() && !userToken && window.electronAPI?.loadCentralSession) {
        const stored = await window.electronAPI.loadCentralSession();
        if (stored?.token && stored?.sessionId) {
          const validation = await requestCentralAuth(
            '/api/auth/session/validate',
            { sessionId: stored.sessionId },
            stored.token,
          );
          if (validation.ok) {
            const provisioned = await window.electronAPI.provisionBackend();
            if (!provisioned?.success) {
              await window.electronAPI.clearCentralSession();
              userToken = null;
            } else {
              axios.defaults.baseURL = API_URL;
              userToken = stored.token;
              localStorage.setItem('token', stored.token);
            }
          } else {
            await window.electronAPI.clearCentralSession();
          }
        }
      }

      if (globalAdminToken) {
        axios.defaults.headers.common['Authorization'] = `Bearer ${globalAdminToken}`
        try {
          await axios.get('/api/global-admin/profile')
          setIsGlobalAdmin(true)
        } catch (err) {
          console.warn('[App] Global admin profile check failed:', err.message)
          localStorage.removeItem('globalAdminToken')
          delete axios.defaults.headers.common['Authorization']
        }
      } else if (userToken) {
        axios.defaults.headers.common['Authorization'] = `Bearer ${userToken}`
        try {
          const response = await axios.get('/api/auth/profile')
          setUser(response.data.user)
        } catch (err) {
          console.warn('[App] User profile check failed:', err.message)
          localStorage.removeItem('token')
          delete axios.defaults.headers.common['Authorization']
          setUser(null)
        }
      } else {
        localStorage.clear()
      }
    } catch (error) {
      console.error('[App] Auth check error:', error.message)
      localStorage.clear()
      delete axios.defaults.headers.common['Authorization']
      setUser(null)
      setIsGlobalAdmin(false)
    } finally {
      setLoading(false)
      console.log('[App] Loading complete')
    }
  }

  const login = (userData, token) => {
    setUser(userData)
    localStorage.setItem('token', token)
    axios.defaults.headers.common['Authorization'] = `Bearer ${token}`
  }

  const logout = async () => {
    if (isElectronRuntime()) {
      const stored = await window.electronAPI?.loadCentralSession?.();
      if (stored?.token && stored?.sessionId) {
        const response = await requestCentralAuth(
          '/api/auth/session/logout',
          { sessionId: stored.sessionId },
          stored.token,
        );
        if (!response.ok) {
          toast.error('Unable to confirm logout with the central session authority. Please try again.');
          return;
        }
        await window.electronAPI.clearCentralSession();
      }
    } else {
      const token = localStorage.getItem('token');
      if (token) {
        try {
          await axios.post('/api/auth/session/logout', {});
        } catch (error) {
          toast.error('Unable to confirm logout. Please try again.');
          return;
        }
      }
    }
    setUser(null)
    setIsGlobalAdmin(false)
    localStorage.removeItem('token')
    localStorage.removeItem('globalAdminToken')
    // Clear notepad password verification on logout
    sessionStorage.removeItem('notepadPasswordVerified')
    sessionStorage.removeItem('notepadPasswordVerifiedAt')
    delete axios.defaults.headers.common['Authorization']
  }

  const globalAdminLogin = (token) => {
    setIsGlobalAdmin(true)
    localStorage.setItem('globalAdminToken', token)
    axios.defaults.headers.common['Authorization'] = `Bearer ${token}`
  }

  const globalAdminLogout = () => {
    setIsGlobalAdmin(false)
    localStorage.removeItem('globalAdminToken')
    if (user) {
      const userToken = localStorage.getItem('token')
      if (userToken) {
        axios.defaults.headers.common['Authorization'] = `Bearer ${userToken}`
      }
    } else {
      delete axios.defaults.headers.common['Authorization']
    }
  }

  if (loading) return <LoadingSpinner />

  // hide AdBanner on specific routes
  const hiddenAdRoutes = [
    '/login',
    '/register',
    '/global-admin-login',
    '/global-admin',
  ]
  const shouldHideAd = hiddenAdRoutes.some((path) =>
    location.pathname.startsWith(path)
  )

  return (
    <>
      <Routes>
        {isGlobalAdmin ? (
          <Route
            path="/*"
            element={
              <GlobalAdminLayout onLogout={globalAdminLogout}>
                <Routes>
                  <Route path="/" element={<GlobalAdminDashboard />} />
                  <Route path="/global-admin/*" element={<GlobalAdminDashboard />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                {/* ✅ Place AdBanner here at the bottom */}
                {!shouldHideAd && <AdBanner />}
              </GlobalAdminLayout>
            }
          />
        ) : (
          <>
            {/* Auth Routes */}
            <Route
              path="/login"
              element={
                user ? (
                  <Navigate to="/email" replace />
                ) : (
                  <AuthLayout>
                    <Login onLogin={login} />
                  </AuthLayout>
                )
              }
            />

            <Route
              path="/global-admin-login"
              element={
                <AuthLayout>
                  <GlobalAdminLogin onLogin={globalAdminLogin} />
                </AuthLayout>
              }
            />
            <Route path="/confirm-email/:token" element={<EmailConfirm />} />

            {/* User Dashboard Routes */}
                        <Route
                          path="/email"
                          element={
                            <ProtectedRoute user={user}>
                              <DashboardLayout user={user} onLogout={logout}>
                                <SenderLicenseGate><EmailDashboard /></SenderLicenseGate>
                                {!shouldHideAd && <AdBanner />}
                              </DashboardLayout>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/sms"
                          element={
                            <ProtectedRoute user={user}>
                              <DashboardLayout user={user} onLogout={logout}>
                                <SenderLicenseGate><SmsDashboard /></SenderLicenseGate>
                                {!shouldHideAd && <AdBanner />}
                              </DashboardLayout>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/settings/sending-ip"
                          element={
                            <ProtectedRoute user={user}>
                              <DashboardLayout user={user} onLogout={logout}>
                                <SendingIpSettings />
                              </DashboardLayout>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/email-sorter"
                          element={
                            <ProtectedRoute user={user}>
                              <DashboardLayout user={user} onLogout={logout}>
                                <EmailSorterDashboard />
                                {!shouldHideAd && <AdBanner />}
                              </DashboardLayout>
                            </ProtectedRoute>
                          }
                        />
                        <Route
                          path="/email-verifier"
                          element={
                            <ProtectedRoute user={user}>
                              <DashboardLayout user={user} onLogout={logout}>
                                <EmailVerifierDashboard />
                                {!shouldHideAd && <AdBanner />}
                              </DashboardLayout>
                            </ProtectedRoute>
                          }
                        />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute user={user}>
                  <DashboardLayout user={user} onLogout={logout}>
                    <Dashboard />
                    {!shouldHideAd && <AdBanner />}
                  </DashboardLayout>
                </ProtectedRoute>
              }
            />
            <Route
              path="/profile/licenses"
              element={
                <ProtectedRoute user={user}>
                  <DashboardLayout user={user} onLogout={logout}>
                    <ProfileLicenses />
                    {!shouldHideAd && <AdBanner />}
                  </DashboardLayout>
                </ProtectedRoute>
              }
            />
            {/* Profile and Items routes removed */}
            <Route
              path="/notepad"
              element={
                <ProtectedRoute user={user}>
                  <DashboardLayout user={user} onLogout={logout}>
                    <Notepad user={user} isAdminMode={false} />
                    {!shouldHideAd && <AdBanner />}
                  </DashboardLayout>
                </ProtectedRoute>
              }
            />
            {/* Escrow Tickets, Tickets and Notifications routes removed */}

            {/* Redirects */}
            <Route
              path="/"
              element={
                user ? <Navigate to="/email" replace /> : <Navigate to="/login" replace />
              }
            />
            <Route path="*" element={<Navigate to="/" replace />} />
          </>
        )}
      </Routes>
    </>
  )
}

export default App













// import { Routes, Route, Navigate } from 'react-router-dom'
// import { useState, useEffect } from 'react'
// import axios from 'axios'
// import AuthLayout from './components/layouts/AuthLayout'
// import DashboardLayout from './components/layouts/DashboardLayout'
// import AdminLayout from './components/layouts/AdminLayout'
// import GlobalAdminLayout from './components/layouts/GlobalAdminLayout'
// import Login from './pages/auth/Login'
// import Register from './pages/auth/Register'
// import EmailConfirm from './pages/auth/EmailConfirm'
// import ResetPassword from './pages/auth/ResetPassword'
// import Dashboard from './pages/user/Dashboard'
// import Profile from './pages/user/Profile'
// import Items from './pages/user/Items'
// import AddItem from './pages/user/AddItem'
// import Tickets from './pages/user/Tickets'
// import EscrowTickets from './pages/user/EscrowTickets'
// import AdminAccess from './pages/user/AdminAccess'
// import UserAdminDashboard from './pages/admin/UserAdminDashboard'
// import UserAdminSettings from './pages/admin/UserAdminSettings'
// import GlobalAdminLogin from './pages/global-admin/GlobalAdminLogin'
// import GlobalAdminDashboard from './pages/global-admin/GlobalAdminDashboard'
// import ProtectedRoute from './components/common/ProtectedRoute'
// import NotificationSystem from './components/common/NotificationSystem'
// import LoadingSpinner from './components/common/LoadingSpinner'
// import toast from 'react-hot-toast'

// // Axios base config

// // Handle expired tokens globally
// axios.interceptors.response.use(
//   (response) => response,
//   (error) => {
//     if (error.response?.status === 401) {
//       const currentPath = window.location.pathname
//       if (!currentPath.includes('/login') && !currentPath.includes('/register') && !currentPath.includes('/global-admin-login')) {
//         localStorage.removeItem('token')
//         localStorage.removeItem('globalAdminToken')
//         localStorage.removeItem('userAdminToken')
//         localStorage.removeItem('userAdminSession')
//         delete axios.defaults.headers.common['Authorization']
//         toast.error('Session expired. Please login again.')
//         window.location.href = '/login'
//       }
//     }
//     return Promise.reject(error)
//   }
// )

// function App() {
//   const [user, setUser] = useState(null)
//   const [loading, setLoading] = useState(true)
//   const [isGlobalAdmin, setIsGlobalAdmin] = useState(false)

//   useEffect(() => {
//     checkAuthStatus()
//   }, [])

//   const checkAuthStatus = async () => {
//     try {
//       const globalAdminToken = localStorage.getItem('globalAdminToken')
//       const userAdminToken = localStorage.getItem('userAdminToken')
//       const userToken = localStorage.getItem('token')

//       if (globalAdminToken) {
//         axios.defaults.headers.common['Authorization'] = `Bearer ${globalAdminToken}`
//         await axios.get('/global-admin/profile')
//         setIsGlobalAdmin(true)
//       } else if (userAdminToken) {
//         axios.defaults.headers.common['Authorization'] = `Bearer ${userAdminToken}`
//         const response = await axios.get('/auth/profile')
//         setUser(response.data.user)
//       } else if (userToken) {
//         axios.defaults.headers.common['Authorization'] = `Bearer ${userToken}`
//         const response = await axios.get('/auth/profile')
//         setUser(response.data.user)
//       } else {
//         localStorage.clear()
//       }
//     } catch (error) {
//       localStorage.clear()
//       delete axios.defaults.headers.common['Authorization']
//       setUser(null)
//       setIsGlobalAdmin(false)
//     } finally {
//       setLoading(false)
//     }
//   }

//   const login = (userData, token) => {
//     setUser(userData)
//     localStorage.setItem('token', token)
//     axios.defaults.headers.common['Authorization'] = `Bearer ${token}`
//   }

//   const logout = () => {
//     setUser(null)
//     setIsGlobalAdmin(false)
//     localStorage.removeItem('token')
//     localStorage.removeItem('globalAdminToken')
//     localStorage.removeItem('userAdminToken')
//     localStorage.removeItem('userAdminSession')
//     delete axios.defaults.headers.common['Authorization']
//   }

//   const globalAdminLogin = (token) => {
//     setIsGlobalAdmin(true)
//     localStorage.setItem('globalAdminToken', token)
//     axios.defaults.headers.common['Authorization'] = `Bearer ${token}`
//   }

//   const globalAdminLogout = () => {
//     setIsGlobalAdmin(false)
//     localStorage.removeItem('globalAdminToken')
//     if (user) {
//       const userToken = localStorage.getItem('token')
//       if (userToken) {
//         axios.defaults.headers.common['Authorization'] = `Bearer ${userToken}`
//       }
//     } else {
//       delete axios.defaults.headers.common['Authorization']
//     }
//   }

//   if (loading) return <LoadingSpinner />

//   return (
//     <>
//       <NotificationSystem />
//       <Routes>
//         {isGlobalAdmin ? (
//           <Route path="/*" element={
//             <GlobalAdminLayout onLogout={globalAdminLogout}>
//               <Routes>
//                 <Route path="/" element={<GlobalAdminDashboard />} />
//                 <Route path="/global-admin/*" element={<GlobalAdminDashboard />} />
//                 <Route path="*" element={<Navigate to="/" replace />} />
//               </Routes>
//             </GlobalAdminLayout>
//           } />
//         ) : (
//           <>
//             {/* Auth Routes */}
//             <Route path="/login" element={
//               user ? <Navigate to="/dashboard" replace /> : 
//               <AuthLayout>
//                 <Login onLogin={login} />
//               </AuthLayout>
//             } />
//             <Route path="/register" element={
//               user ? <Navigate to="/dashboard" replace /> : 
//               <AuthLayout>
//                 <Register onRegister={login} />
//               </AuthLayout>
//             } />
//             <Route path="/global-admin-login" element={
//               <AuthLayout>
//                 <GlobalAdminLogin onLogin={globalAdminLogin} />
//               </AuthLayout>
//             } />
//             <Route path="/confirm-email/:token" element={<EmailConfirm />} />
//             <Route path="/reset-password/:token" element={<ResetPassword />} />

//             {/* User Dashboard Routes */}
//             <Route path="/dashboard" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <Dashboard />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/profile" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <Profile />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/items" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <Items />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/add-item" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <AddItem />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/escrow-tickets" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <EscrowTickets />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/tickets" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <Tickets />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/admin-access" element={
//               <ProtectedRoute user={user}>
//                 <DashboardLayout user={user} onLogout={logout}>
//                   <AdminAccess />
//                 </DashboardLayout>
//               </ProtectedRoute>
//             } />

//             {/* User Admin Routes */}
//             <Route path="/user-admin" element={
//               <ProtectedRoute user={user}>
//                 <AdminLayout user={user} onLogout={logout}>
//                   <UserAdminDashboard />
//                 </AdminLayout>
//               </ProtectedRoute>
//             } />
//             <Route path="/user-admin/settings" element={
//               <ProtectedRoute user={user}>
//                 <AdminLayout user={user} onLogout={logout}>
//                   <UserAdminSettings />
//                 </AdminLayout>
//               </ProtectedRoute>
//             } />

//             {/* Redirects */}
//             <Route path="/" element={
//               user ? <Navigate to="/dashboard" replace /> : <Navigate to="/login" replace />
//             } />
//             <Route path="*" element={<Navigate to="/" replace />} />
//           </>
//         )}
//       </Routes>
//     </>
//   )
// }

// export default App
