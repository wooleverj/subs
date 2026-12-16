import { useEffect, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiError, getCurrentUser, signOut } from '../api/client'
import Button from '../components/ui/button'
import { AuthContext } from './AuthContext'
import LoginScreen from './LoginScreen'

const AUTH_KEY = ['auth', 'me'] as const

export default function AuthGate({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const authQuery = useQuery({
    queryKey: AUTH_KEY,
    queryFn: getCurrentUser,
    retry: false,
    staleTime: 60_000,
  })

  useEffect(() => {
    const handleUnauthorized = () => {
      void queryClient.invalidateQueries({ queryKey: AUTH_KEY })
    }
    window.addEventListener('subs:unauthorized', handleUnauthorized)
    return () => window.removeEventListener('subs:unauthorized', handleUnauthorized)
  }, [queryClient])

  if (authQuery.isPending) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p className="text-slate-500">Loading...</p>
      </div>
    )
  }

  const isUnauthenticated =
    authQuery.error instanceof ApiError && authQuery.error.status === 401

  if (authQuery.error && !isUnauthenticated) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 px-4 text-center">
        <p className="text-sm text-red-500">Could not reach the Subs server.</p>
        <Button variant="secondary" onClick={() => void authQuery.refetch()}>
          Retry
        </Button>
      </div>
    )
  }

  if (!authQuery.data?.user) {
    return <LoginScreen />
  }

  const user = authQuery.data.user
  const handleSignOut = async () => {
    try {
      await signOut()
    } finally {
      queryClient.removeQueries({ predicate: query => query.queryKey[0] !== 'auth' })
      await queryClient.refetchQueries({ queryKey: AUTH_KEY })
    }
  }

  return <AuthContext.Provider value={{ user, signOut: handleSignOut }}>{children}</AuthContext.Provider>
}
