import type { NextFunction, Request, Response } from 'express'
import type { ZodType, ZodTypeDef } from 'zod'
import { ApiError } from './errors'

export function readJson<T>(request: Request, schema: ZodType<T, ZodTypeDef, unknown>): T {
  const parsed = schema.safeParse(request.body)
  if (!parsed.success) {
    throw ApiError.fromZod(parsed.error)
  }
  return parsed.data
}

export function routeParam(request: Request, name = 'id'): string {
  const raw = request.params[name]
  const value = Array.isArray(raw) ? raw[0] : raw
  if (!value) {
    throw new ApiError(400, 'invalid_parameter', `Missing route parameter: ${name}`)
  }
  return value
}

type Handler = (request: Request, response: Response, next: NextFunction) => Promise<unknown>

export function asyncHandler(handler: Handler) {
  return (request: Request, response: Response, next: NextFunction): void => {
    void Promise.resolve(handler(request, response, next)).catch(next)
  }
}

export function errorHandler(error: unknown, _request: Request, response: Response, _next: NextFunction): void {
  void _next
  if (error instanceof ApiError) {
    response.status(error.status).json(error.toBody())
    return
  }

  // Express body-parser surfaces malformed JSON as a SyntaxError with a status.
  if (
    error instanceof SyntaxError &&
    'status' in error &&
    (error as { status?: number }).status === 400
  ) {
    response.status(400).json({
      error: { code: 'invalid_json', message: 'Request body must be valid JSON' },
    })
    return
  }

  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: string }).code
    if (code === '22P02') {
      response.status(400).json({
        error: { code: 'invalid_parameter', message: 'Invalid identifier or value' },
      })
      return
    }
    if (code === '23505') {
      response.status(409).json({
        error: { code: 'conflict', message: 'That record already exists' },
      })
      return
    }
    if (code === '23503') {
      response.status(409).json({
        error: { code: 'conflict', message: 'That change conflicts with related data' },
      })
      return
    }
  }

  console.error('Unhandled API error', error)
  response.status(500).json({
    error: {
      code: 'internal_error',
      message: 'Unexpected server error',
    },
  })
}
