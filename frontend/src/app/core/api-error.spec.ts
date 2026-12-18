import { HttpErrorResponse } from '@angular/common/http';
import { RATE_LIMITED_MESSAGE, toErrorMessage } from './api-error';

const http = (status: number, error: unknown, statusText = '') => new HttpErrorResponse({ status, error, statusText });

describe('toErrorMessage', () => {
  it('uses the ProblemDetail detail from booking-service', () => {
    const problem = { type: 'x', title: 'Insufficient funds', status: 422, detail: 'Balance 100.00 TND is lower than 690.00 TND' };
    expect(toErrorMessage(http(422, problem))).toBe('Balance 100.00 TND is lower than 690.00 TND');
  });

  it('appends Bean Validation field errors', () => {
    const problem = { title: 'Validation failed', detail: 'Request body is invalid', errors: { nights: 'must be less than or equal to 30' } };
    expect(toErrorMessage(http(400, problem))).toBe('Request body is invalid (nights: must be less than or equal to 30)');
  });

  it('uses the ai-service message and zod issues', () => {
    const body = { statusCode: 400, message: 'Validation failed', issues: [{ path: 'nights', message: 'Too big' }] };
    expect(toErrorMessage(http(400, body))).toBe('Validation failed (nights: Too big)');
  });

  it('joins array messages (Nest built-in errors)', () => {
    expect(toErrorMessage(http(400, { statusCode: 400, message: ['a', 'b'] }))).toBe('a; b');
  });

  it('parses JSON sent as text and ignores HTML error pages', () => {
    expect(toErrorMessage(http(404, '{"statusCode":404,"message":"No hotels found"}'))).toBe('No hotels found');
    expect(toErrorMessage(http(502, '<html>Bad Gateway</html>', 'Bad Gateway'))).toBe('Request failed (502 Bad Gateway)');
  });

  it('explains network failures', () => {
    expect(toErrorMessage(http(0, new ProgressEvent('error')))).toContain('Cannot reach the server');
  });

  it('reads chat transport errors whose message is the response body', () => {
    expect(toErrorMessage(new Error('{"statusCode":502,"message":"booking-service is unavailable"}'))).toBe(
      'booking-service is unavailable',
    );
    expect(toErrorMessage(new Error('Failed to fetch'))).toBe('Failed to fetch');
  });

  it('explains gateway rate limiting (429) with the JSON message or a friendly default', () => {
    expect(toErrorMessage(http(429, { statusCode: 429, message: 'Slow down' }))).toBe('Slow down');
    expect(toErrorMessage(http(429, '<html>429 Too Many Requests</html>'))).toBe(RATE_LIMITED_MESSAGE);
  });
});
