import { useState } from 'react'
import { FiLogOut, FiMenu, FiX } from 'react-icons/fi'

export default function GlobalAdminLayout({ children, onLogout }) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)

  return (
    <div className="min-h-screen bg-gray-900 flex flex-col">
      {/* Header */}
      <header className="bg-gray-800 shadow-lg border-b border-gray-700 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center">
              <div>
                <h1 className="text-lg sm:text-xl font-bold text-white">inboxguaranteed</h1>
                <p className="text-xs text-gray-400 hidden sm:block">Global Administration Panel</p>
              </div>
            </div>
            
            {/* Desktop Logout Button */}
            <button
              onClick={onLogout}
              className="hidden sm:flex items-center px-4 py-2 text-red-400 hover:text-red-300 hover:bg-gray-700 rounded-lg transition-colors text-sm"
            >
              <FiLogOut className="w-4 h-4 mr-2" />
              Logout
            </button>

            {/* Mobile Menu Button */}
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              className="sm:hidden p-2 rounded-lg hover:bg-gray-700 text-white"
            >
              {mobileMenuOpen ? (
                <FiX className="w-5 h-5" />
              ) : (
                <FiMenu className="w-5 h-5" />
              )}
            </button>
          </div>

          {/* Mobile Menu */}
          {mobileMenuOpen && (
            <div className="sm:hidden pb-3 border-t border-gray-700">
              <button
                onClick={() => {
                  onLogout()
                  setMobileMenuOpen(false)
                }}
                className="flex items-center w-full px-4 py-2 text-red-400 hover:text-red-300 hover:bg-gray-700 rounded-lg transition-colors text-sm mt-2"
              >
                <FiLogOut className="w-4 h-4 mr-2" />
                Logout
              </button>
            </div>
          )}
        </div>
      </header>

      {/* Main content - Full width with responsive padding */}
      <main className="flex-1 w-full overflow-x-hidden">
        {children}
      </main>

      {/* Click outside mobile menu */}
      {mobileMenuOpen && (
        <div 
          className="fixed inset-0 z-30 sm:hidden" 
          onClick={() => setMobileMenuOpen(false)}
        />
      )}
    </div>
  )
}