import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { errorMessage, getAuthConfig, signInWithGoogle } from '../api/client'
import BasketballIcon from '../components/BasketballIcon'
import Card from '../components/ui/card'

export default function LoginScreen() {
  const queryClient = useQueryClient()
  const { data: config, error: configError, isLoading } = useQuery({
    queryKey: ['auth', 'config'],
    queryFn: getAuthConfig,
    staleTime: Infinity,
  })
  const buttonRef = useRef<HTMLDivElement>(null)
  const [error, setError] = useState('')
  const [signingIn, setSigningIn] = useState(false)

  useEffect(() => {
    const clientId = config?.googleClientId
    if (!clientId) return

    let cancelled = false
    let attempts = 0
    const timer = window.setInterval(() => {
      if (cancelled) return
      const google = window.google
      if (!google?.accounts?.id) {
        attempts += 1
        if (attempts > 100) {
          window.clearInterval(timer)
          setError('Google sign-in failed to load. Refresh the page and try again.')
        }
        return
      }

      window.clearInterval(timer)
      google.accounts.id.initialize({
        client_id: clientId,
        callback: async response => {
          if (!response.credential) return
          setSigningIn(true)
          setError('')
          try {
            await signInWithGoogle(response.credential)
            await queryClient.refetchQueries({ queryKey: ['auth', 'me'] })
          } catch (caught) {
            setError(errorMessage(caught))
          } finally {
            setSigningIn(false)
          }
        },
      })
      if (buttonRef.current) {
        google.accounts.id.renderButton(buttonRef.current, {
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
        })
      }
    }, 100)

    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [config?.googleClientId, queryClient])

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
      <Card className="w-full max-w-sm p-8 text-center">
        <BasketballIcon className="mx-auto mb-4 h-12 w-12 text-orange-500" />
        <h1 className="text-2xl font-bold text-slate-900">Subs</h1>
        <p className="mt-1 text-sm text-slate-500">Basketball lineup manager</p>

        <div className="mt-8">
          {isLoading ? (
            <p className="text-sm text-slate-500">Loading sign-in...</p>
          ) : configError ? (
            <p className="text-sm text-red-500">{errorMessage(configError)}</p>
          ) : !config?.googleClientId ? (
            <p className="text-sm text-red-500">Google sign-in is not configured on the server.</p>
          ) : (
            <>
              <div ref={buttonRef} className="flex justify-center" />
              {signingIn && <p className="mt-3 text-sm text-slate-500">Signing in...</p>}
            </>
          )}
          {error && <p className="mt-4 text-sm text-red-500">{error}</p>}
        </div>

        <p className="mt-8 text-xs text-slate-400">
          Sign in with an approved Google account. Access is limited to the owner's allowlist.
        </p>
      </Card>
    </div>
  )
}
