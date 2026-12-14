import { useState, useEffect } from 'react'
import { Users, UserPlus, Copy, Eye, EyeOff, Trash2, ToggleRight, ToggleLeft, Search, ChevronDown } from 'lucide-react'
import axios from '../../utils/apiClient'
import toast from 'react-hot-toast'
import SorterLicenseManagement from './SorterLicenseManagement'
import GlobalLicenseManagement from './GlobalLicenseManagement'

export default function GlobalAdminDashboard() {
  const [activeTab, setActiveTab] = useState('users')
  const [users, setUsers] = useState([])
  const [loading, setLoading] = useState(false)
  const [showCreateUserModal, setShowCreateUserModal] = useState(false)
  const [createUserData, setCreateUserData] = useState({
    firstName: '',
    lastName: ''
  })
  const [searchQuery, setSearchQuery] = useState('')
  const [expandedUser, setExpandedUser] = useState(null)
  const [ipInputs, setIpInputs] = useState({})
  const [addingIp, setAddingIp] = useState({}) // Track loading state for IP add buttons

  useEffect(() => {
    fetchUsers()
  }, [])

  const fetchUsers = async () => {
    setLoading(true)
    try {
      const response = await axios.get('/api/global-admin/users')
      setUsers(response.data.users || [])
    } catch (error) {
      toast.error('Error loading users')
      console.error('Error:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleCreateUser = async (e) => {
    e.preventDefault()

    if (!createUserData.firstName.trim() || !createUserData.lastName.trim()) {
      toast.error('First name and last name are required')
      return
    }

    try {
      const response = await axios.post('/api/global-admin/create-user', {
        firstName: createUserData.firstName.trim(),
        lastName: createUserData.lastName.trim()
      })

      const { user } = response.data
      
      // Copy credentials to clipboard for easy access
      const credentials = `Email: ${user.email}\nPassword: ${user.password}`
      navigator.clipboard.writeText(credentials)
      
      toast.success('User created! Credentials copied to clipboard.')
      toast.custom((t) => (
        <div className='bg-white p-4 rounded-lg shadow-lg border-l-4 border-green-500'>
          <p className='font-semibold mb-2'>New User Created:</p>
          <p className='text-sm text-gray-600 mb-2'>Email: <span className='font-mono text-gray-800'>{user.email}</span></p>
          <p className='text-sm text-gray-600'>Password: <span className='font-mono text-gray-800'>{user.password}</span></p>
          <p className='text-xs text-gray-500 mt-2'>Credentials copied to clipboard</p>
        </div>
      ), { duration: 8000 })
      
      setCreateUserData({ firstName: '', lastName: '' })
      setShowCreateUserModal(false)
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error creating user')
      console.error('Error:', error)
    }
  }

  const handleDisableUser = async (userId) => {
    try {
      await axios.put(`/api/global-admin/users/${userId}/disable`)
      toast.success('User disabled successfully')
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error disabling user')
      console.error('Error:', error)
    }
  }

  const handleEnableUser = async (userId) => {
    try {
      await axios.put(`/api/global-admin/users/${userId}/enable`)
      toast.success('User enabled successfully')
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error enabling user')
      console.error('Error:', error)
    }
  }

  const handleToggleNotepad = async (userId, enabled) => {
    try {
      await axios.put(`/api/global-admin/users/${userId}/notepad`, { enabled })
      toast.success(`Notepad ${enabled ? 'enabled' : 'disabled'} for user`)
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error updating notepad setting')
      console.error('Error:', error)
    }
  }

  const handleDeleteUser = async (userId) => {
    if (!confirm('Permanently delete this user and all associated data? This action cannot be undone.')) return
    try {
      await axios.delete(`/api/global-admin/users/${userId}`)
      toast.success('User permanently deleted')
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error deleting user')
      console.error('Error:', error)
    }
  }

  const handleToggleUserDetails = (userId) => {
    setExpandedUser(expandedUser === userId ? null : userId)
  }

  const handleIpInputChange = (userId, value) => {
    setIpInputs((prev) => ({ ...prev, [userId]: value }))
  }

  const handleAddAuthorizedIp = async (userId) => {
    const ip = (ipInputs[userId] || '').trim()
    if (!ip) {
      toast.error('Please enter an IP address')
      return
    }

    // Set loading state for this specific user
    setAddingIp(prev => ({ ...prev, [userId]: true }))

    try {
      await axios.post(`/api/global-admin/users/${userId}/authorized-ips`, { ip })
      toast.success('IP address added')
      setIpInputs((prev) => ({ ...prev, [userId]: '' }))
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error adding authorized IP')
      console.error('Error:', error)
    } finally {
      // Clear loading state
      setAddingIp(prev => ({ ...prev, [userId]: false }))
    }
  }

  const handleRemoveAuthorizedIp = async (userId, ip) => {
    try {
      await axios.delete(`/api/global-admin/users/${userId}/authorized-ips/${encodeURIComponent(ip)}`)
      toast.success('IP address removed')
      fetchUsers()
    } catch (error) {
      toast.error(error.response?.data?.message || 'Error removing authorized IP')
      console.error('Error:', error)
    }
  }

  const tabs = [
    { id: 'users', name: 'Users', icon: Users }
  ]

  const filteredUsers = users.filter(user =>
    user.firstName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    user.lastName?.toLowerCase().includes(searchQuery.toLowerCase()) ||
    user.email?.toLowerCase().includes(searchQuery.toLowerCase())
  )

  if (loading && users.length === 0) {
    return (
      <div className='min-h-screen bg-gray-50 flex items-center justify-center'>
        <div className='text-center'>
          <div className='w-12 h-12 animate-spin rounded-full border-4 border-blue-500 border-t-transparent mx-auto mb-4'></div>
          <p className='text-gray-600'>Loading users...</p>
        </div>
      </div>
    )
  }

  return (
    <div className='min-h-screen bg-gray-50'>
      {/* Top Navigation */}
      <div className='bg-white shadow-sm border-b border-gray-200'>
        <div className='max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4'>
          <div className='flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4'>
            <div>
              <h1 className='text-xl sm:text-2xl font-bold text-gray-900'>inboxguaranteed</h1>
              <p className='text-xs sm:text-sm text-gray-600'>Global Administration Panel</p>
            </div>
            <div className='flex flex-wrap gap-2'>
              <button
                onClick={() => setActiveTab('users')}
                className={`rounded-lg px-4 py-2 font-medium transition ${activeTab === 'users' ? 'bg-slate-800 text-white' : 'border bg-white text-gray-700'}`}
              >
                Users
              </button>
              <button
                onClick={() => setActiveTab('sorter-licenses')}
                className={`rounded-lg px-4 py-2 font-medium transition ${activeTab === 'sorter-licenses' ? 'bg-slate-800 text-white' : 'border bg-white text-gray-700'}`}
              >
                Product Licenses
              </button>
              <button
                onClick={() => setActiveTab('global-licenses')}
                className={`rounded-lg px-4 py-2 font-medium transition ${activeTab === 'global-licenses' ? 'bg-slate-800 text-white' : 'border bg-white text-gray-700'}`}
              >
                Global Licenses
              </button>
              {activeTab === 'users' && (
                <button
                  onClick={() => setShowCreateUserModal(true)}
                  className='inline-flex items-center justify-center px-4 py-2 rounded-lg bg-blue-600 text-white font-medium hover:bg-blue-700 transition'
                >
                  <UserPlus className='w-5 h-5 mr-2' />
                  <span>Create User</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className='max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8'>
        {activeTab === 'sorter-licenses' ? <SorterLicenseManagement /> : activeTab === 'global-licenses' ? <GlobalLicenseManagement /> : (
        <div className='space-y-6'>
          {/* Search Bar */}
          <div className='bg-white rounded-lg shadow-sm border border-gray-200 p-4'>
            <div className='relative'>
              <Search className='absolute left-3 top-3 w-5 h-5 text-gray-400' />
              <input
                type='text'
                placeholder='Search by name or email...'
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className='w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm sm:text-base'
              />
            </div>
          </div>

          {/* Users List */}
          {filteredUsers.length === 0 ? (
            <div className='bg-white rounded-lg shadow-sm border border-gray-200 p-12 text-center'>
              <Users className='w-12 h-12 text-gray-400 mx-auto mb-4' />
              <p className='text-gray-600 font-medium'>No users found</p>
              <p className='text-gray-500 text-sm mt-1'>Create a new user to get started</p>
            </div>
          ) : (
            <div className='space-y-3'>
              {filteredUsers.map(user => (
                <div
                  key={user._id}
                  className='bg-white rounded-lg shadow-sm border border-gray-200 overflow-hidden hover:shadow-md transition'
                >
                  <div className='p-4 sm:p-6'>
                    {/* User Info and Status */}
                    <div className='flex flex-col gap-3 mb-4'>
                      <div className='flex items-start gap-3'>
                        <div className='w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0'>
                          <span className='text-blue-600 font-semibold text-sm'>
                            {user.firstName?.[0]}{user.lastName?.[0]}
                          </span>
                        </div>
                        <div className='min-w-0 flex-1'>
                          <p className='font-semibold text-gray-900 text-sm sm:text-base'>
                            {user.firstName} {user.lastName}
                          </p>
                          <p className='text-xs sm:text-sm text-gray-500 break-all'>{user.email}</p>
                        </div>
                      </div>

                      {/* Status Badge */}
                      <div className={`inline-flex w-fit px-3 py-1 rounded-full text-xs sm:text-sm font-medium ${
                        user.isActive
                          ? 'bg-green-100 text-green-800'
                          : 'bg-red-100 text-red-800'
                      }`}>
                        {user.isActive ? 'Active' : 'Disabled'}
                      </div>
                    </div>

                    {/* Action Buttons */}
                    <div className='grid grid-cols-2 gap-2 mb-4 sm:grid-cols-4'>
                      {user.isActive ? (
                        <button
                          onClick={() => handleDisableUser(user._id)}
                          className='inline-flex items-center justify-center px-2 py-2 rounded-lg bg-red-50 text-red-600 hover:bg-red-100 transition font-medium text-xs sm:text-sm'
                          title='Disable this user'
                        >
                          <ToggleRight className='w-4 h-4 mr-1' />
                          <span className='hidden sm:inline'>Disable</span>
                          <span className='sm:hidden'>Off</span>
                        </button>
                      ) : (
                        <button
                          onClick={() => handleEnableUser(user._id)}
                          className='inline-flex items-center justify-center px-2 py-2 rounded-lg bg-green-50 text-green-600 hover:bg-green-100 transition font-medium text-xs sm:text-sm'
                          title='Enable this user'
                        >
                          <ToggleLeft className='w-4 h-4 mr-1' />
                          <span className='hidden sm:inline'>Enable</span>
                          <span className='sm:hidden'>On</span>
                        </button>
                      )}

                      <button
                        onClick={() => handleToggleNotepad(user._id, !user?.adminConfig?.notepadEnabled)}
                        className={`inline-flex items-center justify-center px-2 py-2 rounded-lg transition font-medium text-xs sm:text-sm ${
                          user?.adminConfig?.notepadEnabled
                            ? 'bg-blue-50 text-blue-600 hover:bg-blue-100'
                            : 'bg-gray-50 text-gray-600 hover:bg-gray-100'
                        }`}
                        title={`${
                          user?.adminConfig?.notepadEnabled ? 'Disable' : 'Enable'
                        } notepad`}
                      >
                        {user?.adminConfig?.notepadEnabled ? (
                          <Eye className='w-4 h-4 mr-1' />
                        ) : (
                          <EyeOff className='w-4 h-4 mr-1' />
                        )}
                        <span className='hidden sm:inline'>Notepad</span>
                      </button>
                      
                      <button
                        onClick={() => handleDeleteUser(user._id)}
                        className='inline-flex items-center justify-center px-2 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700 transition font-medium text-xs sm:text-sm'
                        title='Delete this user'
                      >
                        <Trash2 className='w-4 h-4 mr-1' />
                        <span className='hidden sm:inline'>Delete</span>
                      </button>
                    </div>

                    {/* Expanded Details */}
                    {expandedUser === user._id && (
                      <div className='mt-4 pt-4 border-t border-gray-200 text-sm space-y-4'>
                        <div className='grid grid-cols-1 sm:grid-cols-2 gap-4'>
                          <div>
                            <p className='text-gray-600 text-xs sm:text-sm'>Created</p>
                            <p className='text-gray-900 font-medium text-sm sm:text-base'>
                              {new Date(user.createdAt).toLocaleDateString()}
                            </p>
                          </div>
                          <div>
                            <p className='text-gray-600 text-xs sm:text-sm'>User ID</p>
                            <p className='text-gray-900 font-mono text-xs break-all'>{user._id}</p>
                          </div>
                        </div>

                        <div>
                          <p className='text-gray-600 mb-2 text-xs sm:text-sm font-medium'>Authorized IPs</p>
                          <div className='space-y-2'>
                            {(user.authorizedIps || []).length === 0 ? (
                              <p className='text-gray-500 text-xs sm:text-sm'>No IP addresses authorized yet.</p>
                            ) : (
                              <div className='grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-40 overflow-y-auto'>
                                {(user.authorizedIps || []).map((ipObj) => (
                                  <div key={ipObj._id} className='flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-3 py-2 text-xs sm:text-sm'>
                                    <span className='font-mono text-gray-700 break-all'>{ipObj.ip}</span>
                                    <button
                                      onClick={() => handleRemoveAuthorizedIp(user._id, ipObj.ip)}
                                      className='text-red-500 hover:text-red-700 text-xs ml-2 flex-shrink-0 font-medium'
                                    >
                                      Remove
                                    </button>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className='mt-3 flex flex-col sm:flex-row gap-2'>
                            <input
                              value={ipInputs[user._id] || ''}
                              onChange={(e) => handleIpInputChange(user._id, e.target.value)}
                              placeholder='Add IP'
                              className='flex-1 px-3 py-2 border border-gray-300 rounded-lg outline-none focus:ring-2 focus:ring-blue-500 text-xs sm:text-sm'
                            />
                            <button
                              onClick={() => handleAddAuthorizedIp(user._id)}
                              disabled={addingIp[user._id]}
                              className="px-3 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-blue-400 disabled:cursor-not-allowed text-xs sm:text-sm flex items-center justify-center gap-1 whitespace-nowrap"
                            >
                              {addingIp[user._id] ? (
                                <>
                                  <div className="w-3 h-3 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                                  <span className="hidden sm:inline">Adding</span>
                                </>
                              ) : (
                                'Add'
                              )}
                            </button>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Expand Button */}
                  <button
                    onClick={() => handleToggleUserDetails(user._id)}
                    className='w-full px-4 py-2 border-t border-gray-200 text-gray-600 hover:bg-gray-50 transition flex items-center justify-center gap-1 text-xs sm:text-sm font-medium'
                  >
                    <ChevronDown className={`w-4 h-4 transition ${expandedUser === user._id ? 'rotate-180' : ''}`} />
                    {expandedUser === user._id ? 'Hide Details' : 'Show Details'}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
        )}
      </div>

      {/* Create User Modal */}
      {showCreateUserModal && (
        <div className='fixed inset-0 z-50 bg-black bg-opacity-50 flex items-center justify-center p-3 sm:p-4'>
          <div className='bg-white rounded-lg shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto'>
            <div className='px-4 sm:px-6 py-4 border-b border-gray-200'>
              <h3 className='text-lg font-semibold text-gray-900'>Create New User</h3>
              <p className='text-xs sm:text-sm text-gray-600 mt-1'>
                A random email and password will be generated automatically.
              </p>
            </div>

            <form onSubmit={handleCreateUser} className='p-4 sm:p-6 space-y-4'>
              <div>
                <label className='block text-xs sm:text-sm font-medium text-gray-700 mb-1'>
                  First Name *
                </label>
                <input
                  type='text'
                  required
                  value={createUserData.firstName}
                  onChange={(e) => setCreateUserData({
                    ...createUserData,
                    firstName: e.target.value
                  })}
                  placeholder='Enter first name'
                  className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm'
                />
              </div>

              <div>
                <label className='block text-xs sm:text-sm font-medium text-gray-700 mb-1'>
                  Last Name *
                </label>
                <input
                  type='text'
                  required
                  value={createUserData.lastName}
                  onChange={(e) => setCreateUserData({
                    ...createUserData,
                    lastName: e.target.value
                  })}
                  placeholder='Enter last name'
                  className='w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent outline-none text-sm'
                />
              </div>

              <div className='bg-blue-50 border border-blue-200 rounded-lg p-3 text-xs sm:text-sm text-blue-800'>
                <p className='font-medium mb-1'>Note:</p>
                <p>The generated credentials will be displayed and copied to clipboard after creation.</p>
              </div>

              <div className='flex gap-3 pt-4 flex-col sm:flex-row'>
                <button
                  type='button'
                  onClick={() => setShowCreateUserModal(false)}
                  className='flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-lg font-medium hover:bg-gray-50 transition text-sm'
                >
                  Cancel
                </button>
                <button
                  type='submit'
                  className='flex-1 px-4 py-2 bg-blue-600 text-white rounded-lg font-medium hover:bg-blue-700 transition flex items-center justify-center gap-2 text-sm'
                >
                  <UserPlus className='w-4 h-4' />
                  <span>Create User</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
