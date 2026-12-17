import { useState, useEffect } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { 
  FiMessageSquare, 
  FiPhone,
  FiSettings,
  FiLogOut,
  FiBell,
  FiMenu,
  FiX,
  FiFileText,
  FiLayers,
  FiShield,
  FiMinus,
  FiSquare,
  FiX as FiClose,
  FiUser
} from 'react-icons/fi'
import { isElectron, minimizeWindow, maximizeWindow, closeWindow } from '../../utils/electron'
import { refreshApplicationLicenseStatus, subscribeApplicationLicenseStatus } from '../../utils/licenseState'

export default function DashboardLayout({ children, user, onLogout }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [licenseStatus, setLicenseStatus] = useState(null)
  const location = useLocation()

  useEffect(() => {
    const unsubscribe = subscribeApplicationLicenseStatus(setLicenseStatus)
    refreshApplicationLicenseStatus()
      .catch((error) => console.error('[Dashboard] Failed to load license status:', error))
    return unsubscribe
  }, [user?._id, location.pathname])

  // Build navigation items dynamically; notepad only if enabled for this user
  const navigation = []
  navigation.push({ name: 'Profile & Licenses', href: '/profile/licenses', icon: FiUser })
  if (user?.adminConfig?.notepadEnabled) {
    navigation.push({ name: 'Notepad', href: '/notepad', icon: FiFileText })
  }
  navigation.push({ name: 'Email', href: '/email', icon: FiMessageSquare })
  navigation.push({ name: 'SMS', href: '/sms', icon: FiPhone })
  navigation.push({ name: 'Email Sorter Pro Max', href: '/email-sorter', icon: FiLayers })
  navigation.push({ name: 'Advanced Email Verifier', href: '/email-verifier', icon: FiShield })
  navigation.push({ name: 'Sending IP', href: '/settings/sending-ip', icon: FiSettings })

  const isActive = (href) => {
    return location.pathname === href
  }
  const isMainDashboard = location.pathname === '/dashboard' || location.pathname === '/email'
  const showLicenseReminder = isMainDashboard && licenseStatus && !licenseStatus.allFeatureAccessActive

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col">
      {/* Header */}
      <header className="bg-white shadow-sm border-b border-gray-200 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 md:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            {/* Logo */}
            <div className="flex items-center">
              <Link to="/email" className="flex items-center">
                <h1 className="text-lg sm:text-xl font-bold text-primary-600">
                  InboxGuaranteed
                </h1>
              </Link>
            </div>

            {/* Desktop Navigation */}
            <nav className="hidden md:flex items-center space-x-4 lg:space-x-8">
              {navigation.map((item) => {
                const Icon = item.icon
                return (
                  <Link
                    key={item.name}
                    to={item.href}
                    className={`flex items-center px-3 py-2 text-xs lg:text-sm font-medium rounded-lg transition-colors relative ${
                      isActive(item.href)
                        ? 'bg-primary-50 text-primary-700'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 mr-2" />
                    {item.name}
                  </Link>
                )
              })}
            </nav>

            {/* Right side */}
            <div className="flex items-center space-x-2 sm:space-x-4">
              {/* Window Controls (Electron only) */}
              {isElectron() && (
                <div className="hidden md:flex items-center space-x-1">
                  <button
                    onClick={minimizeWindow}
                    className="p-1.5 hover:bg-gray-100 rounded transition-colors"
                    title="Minimize"
                  >
                    <FiMinus className="w-4 h-4 text-gray-600" />
                  </button>
                  <button
                    onClick={maximizeWindow}
                    className="p-1.5 hover:bg-gray-100 rounded transition-colors"
                    title="Maximize/Restore"
                  >
                    <FiSquare className="w-4 h-4 text-gray-600" />
                  </button>
                  <button
                    onClick={closeWindow}
                    className="p-1.5 hover:bg-red-100 rounded transition-colors"
                    title="Close"
                  >
                    <FiClose className="w-4 h-4 text-red-600" />
                  </button>
                </div>
              )}

              {/* Logout Button */}
              <button
                onClick={onLogout}
                className="hidden sm:flex items-center px-3 py-2 text-xs lg:text-sm text-red-600 hover:bg-red-50 rounded-lg transition-colors font-medium"
              >
                <FiLogOut className="w-4 h-4 mr-1" />
                <span className="hidden sm:inline">Logout</span>
              </button>

              {/* Mobile logout button */}
              <button
                onClick={onLogout}
                className="sm:hidden p-2 text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                title="Logout"
              >
                <FiLogOut className="w-5 h-5" />
              </button>

              {/* Mobile menu button */}
              <button
                onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
                className="md:hidden p-2 rounded-lg hover:bg-gray-50"
                title={mobileMenuOpen ? "Close menu" : "Open menu"}
              >
                {mobileMenuOpen ? (
                  <FiX className="w-5 h-5" />
                ) : (
                  <FiMenu className="w-5 h-5" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Mobile Navigation */}
        {mobileMenuOpen && (
          <div className="md:hidden border-t border-gray-200 bg-white">
            <div className="px-3 sm:px-4 py-2 space-y-1">
              {navigation.map((item) => {
                const Icon = item.icon
                return (
                  <Link
                    key={item.name}
                    to={item.href}
                    onClick={() => setMobileMenuOpen(false)}
                    className={`flex items-center px-3 py-2 text-sm font-medium rounded-lg transition-colors ${
                      isActive(item.href)
                        ? 'bg-primary-50 text-primary-700'
                        : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50'
                    }`}
                  >
                    <Icon className="w-4 h-4 mr-3" />
                    {item.name}
                  </Link>
                )
              })}
            </div>
          </div>
        )}
      </header>

      {/* Main content */}
      <main className="w-full">
        <div className="max-w-7xl mx-auto px-3 sm:px-4 md:px-6 lg:px-8 py-6 sm:py-8">
          {isMainDashboard && licenseStatus?.allFeatureAccessActive && (
            <div role="status" className="mb-5 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-800">
              {licenseStatus.globalActive
                ? 'Global Application License active — all licensed InboxGuaranteed features are unlocked.'
                : 'All individual InboxGuaranteed feature licenses are active.'}
            </div>
          )}
          {showLicenseReminder && (
            <div className="mb-5 rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm text-blue-900">
              <h2 className="font-semibold">Need to Activate InboxGuaranteed Features?</h2>
              <p className="mt-1">Contact the Global Admin to request an independent lifetime license key for individual features such as Email Sorter Pro, Advanced Email Verifier, or the Sender module. You can also request a Global Application License Key to unlock all features with one key.</p>
              <p className="mt-1">Already have an active license? You can ignore this notification.</p>
              <Link to="/profile/licenses" className="mt-2 inline-block font-semibold underline">View or activate your licenses</Link>
            </div>
          )}
          {children}
        </div>
      </main>

      {/* Click outside to close mobile menu */}
      {mobileMenuOpen && (
        <div 
          className="fixed inset-0 z-30" 
          onClick={() => {
            setMobileMenuOpen(false)
          }}
        />
      )}
    </div>
  )
}