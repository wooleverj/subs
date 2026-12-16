import type {
  BootstrapData,
  CreateGameInput,
  CreatePlayerInput,
  CreateTeamInput,
  Game,
  Player,
  Segment,
  Shift,
  ShiftSplit,
  Team,
  UpdatePlayerInput,
  UpdateRosterInput,
  UpdateTeamInput,
} from '@subs/shared'

export interface GameState {
  game: Game
  segments: Segment[]
  shifts: Shift[]
  shiftSplits: ShiftSplit[]
}

export interface ErrorBody {
  error?: {
    code?: string
    message?: string
    fields?: Record<string, string>
  }
}

export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly fields?: Record<string, string>

  constructor(status: number, code: string, message: string, fields?: Record<string, string>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}

export type Connectivity = 'online' | 'offline'

let connectivity: Connectivity = 'online'
const listeners = new Set<() => void>()

function setConnectivity(next: Connectivity): void {
  if (connectivity === next) return
  connectivity = next
  for (const listener of listeners) listener()
}

export function getConnectivity(): Connectivity {
  return connectivity
}

export function subscribeConnectivity(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => setConnectivity('online'))
  window.addEventListener('offline', () => setConnectivity('offline'))
  if (!navigator.onLine) connectivity = 'offline'
}

const apiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') ?? ''
const REQUEST_TIMEOUT_MS = 15_000

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    setConnectivity('offline')
    throw new ApiError(0, 'offline', 'You are offline. Reconnect to make changes.')
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  let response: Response
  try {
    response = await fetch(`${apiBase}${path}`, {
      ...init,
      credentials: init?.credentials ?? 'same-origin',
      signal: controller.signal,
      headers: {
        ...(init?.body ? { 'content-type': 'application/json' } : {}),
        ...init?.headers,
      },
    })
  } catch (error) {
    setConnectivity('offline')
    const message = error instanceof DOMException && error.name === 'AbortError'
      ? 'The request timed out. Check your connection and try again.'
      : 'Could not reach the Subs server. Check your connection and try again.'
    throw new ApiError(0, 'network_error', message)
  } finally {
    clearTimeout(timer)
  }

  setConnectivity('online')

  if (response.status === 204) {
    return undefined as T
  }

  const text = await response.text()
  let body: unknown = undefined
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = undefined
    }
  }

  if (!response.ok) {
    if (response.status === 401 && typeof window !== 'undefined' && !path.startsWith('/api/auth')) {
      window.dispatchEvent(new Event('subs:unauthorized'))
    }
    const errorBody = body as ErrorBody | undefined
    throw new ApiError(
      response.status,
      errorBody?.error?.code ?? 'request_failed',
      errorBody?.error?.message ?? `Request failed with status ${response.status}`,
      errorBody?.error?.fields,
    )
  }

  return body as T
}

export interface AuthUser {
  email: string
}

export interface AuthConfig {
  googleClientId: string
}

export function getAuthConfig(): Promise<AuthConfig> {
  return request<AuthConfig>('/api/auth/config')
}

export function getCurrentUser(): Promise<{ user: AuthUser }> {
  return request<{ user: AuthUser }>('/api/auth/me')
}

export function signInWithGoogle(credential: string): Promise<{ user: AuthUser }> {
  return request<{ user: AuthUser }>('/api/auth/google', {
    method: 'POST',
    body: JSON.stringify({ credential }),
  })
}

export async function signOut(): Promise<void> {
  await request('/api/auth/logout', { method: 'POST' })
}

export function getBootstrap(): Promise<BootstrapData> {
  return request<BootstrapData>('/api/bootstrap')
}

export function getHealth(): Promise<{ status: string; database: string }> {
  return request('/api/health')
}

export function createTeam(input: CreateTeamInput): Promise<Team> {
  return request('/api/teams', { method: 'POST', body: JSON.stringify(input) })
}

export function updateTeam(id: string, input: UpdateTeamInput): Promise<Team> {
  return request(`/api/teams/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function deleteTeam(id: string): Promise<void> {
  await request(`/api/teams/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function createPlayer(teamId: string, input: CreatePlayerInput): Promise<Player> {
  return request(`/api/teams/${encodeURIComponent(teamId)}/players`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function updatePlayer(id: string, input: UpdatePlayerInput): Promise<Player> {
  return request(`/api/players/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) })
}

export async function deletePlayer(id: string): Promise<void> {
  await request(`/api/players/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function createGame(teamId: string, input: CreateGameInput): Promise<GameState> {
  return request(`/api/teams/${encodeURIComponent(teamId)}/games`, {
    method: 'POST',
    body: JSON.stringify(input),
  })
}

export function reshuffleGame(gameId: string): Promise<GameState> {
  return request(`/api/games/${encodeURIComponent(gameId)}/reshuffle`, { method: 'POST' })
}

export function startGame(gameId: string): Promise<GameState> {
  return request(`/api/games/${encodeURIComponent(gameId)}/start`, { method: 'POST' })
}

export function advanceGame(gameId: string): Promise<GameState> {
  return request(`/api/games/${encodeURIComponent(gameId)}/advance`, { method: 'POST' })
}

export function uncompleteGame(gameId: string): Promise<GameState> {
  return request(`/api/games/${encodeURIComponent(gameId)}/uncomplete`, { method: 'POST' })
}

export function injurySubstitution(
  gameId: string,
  shiftId: string,
  playerOutId: string,
  playerInId: string,
): Promise<GameState> {
  return request(`/api/games/${encodeURIComponent(gameId)}/injury-sub`, {
    method: 'POST',
    body: JSON.stringify({ shiftId, playerOutId, playerInId }),
  })
}

export function updateActiveRoster(gameId: string, input: UpdateRosterInput): Promise<GameState> {
  return request(`/api/games/${encodeURIComponent(gameId)}/roster`, {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.fields && Object.keys(error.fields).length > 0) {
      return Object.values(error.fields).join(' ')
    }
    return error.message
  }
  if (error instanceof Error) return error.message
  return 'Something went wrong. Try again.'
}
