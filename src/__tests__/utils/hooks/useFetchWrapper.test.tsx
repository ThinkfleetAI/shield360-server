/**
 * @jest-environment jsdom
 */
import { renderHook, act } from '@testing-library/react';
import useFetchWrapper from '@/utils/hooks/useFetchWrapper';
import * as api from '@/utils/api';

jest.mock('@/utils/api');

const mockGetData = api.getData as jest.MockedFunction<typeof api.getData>;
const mockDeleteData = api.deleteData as jest.MockedFunction<typeof api.deleteData>;

describe('useFetchWrapper', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('initializes with default state', () => {
    const { result } = renderHook(() => useFetchWrapper());
    expect(result.current.data).toBeNull();
    expect(result.current.isLoading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.isFetched).toBe(false);
    expect(typeof result.current.fireRequest).toBe('function');
  });

  it('sets data on successful GET request', async () => {
    const mockData = { items: [1, 2, 3] };
    mockGetData.mockResolvedValue(mockData);

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
      });
    });

    expect(result.current.data).toEqual(mockData);
    expect(result.current.error).toBeNull();
    expect(result.current.isFetched).toBe(true);
    expect(result.current.isLoading).toBe(false);
  });

  it('calls successCb with response data', async () => {
    const mockData = { result: 'success' };
    mockGetData.mockResolvedValue(mockData);
    const successCb = jest.fn();

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
        successCb,
      });
    });

    expect(successCb).toHaveBeenCalledWith(mockData);
  });

  it('extracts nested data via responseDataKey', async () => {
    const mockData = { nested: { value: 42 } };
    mockGetData.mockResolvedValue(mockData);

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
        responseDataKey: 'nested',
      });
    });

    expect(result.current.data).toEqual({ value: 42 });
  });

  it('handles response with err field', async () => {
    const mockErrorResponse = { err: 'Something went wrong' };
    mockGetData.mockResolvedValue(mockErrorResponse);
    const failureCb = jest.fn();

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
        failureCb,
      });
    });

    expect(result.current.data).toBeNull();
    expect(result.current.error).toBe('Something went wrong');
    expect(failureCb).toHaveBeenCalledWith('Something went wrong');
  });

  it('handles thrown errors from the API call', async () => {
    mockGetData.mockRejectedValue(new Error('Network failure'));
    const failureCb = jest.fn();

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
        failureCb,
      });
    });

    expect(result.current.data).toBeNull();
    expect(result.current.error).toBeTruthy();
    expect(result.current.isFetched).toBe(true);
    expect(failureCb).toHaveBeenCalled();
  });

  it('handles POST request the same as GET', async () => {
    const mockData = { created: true };
    mockGetData.mockResolvedValue(mockData);

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/items',
        requestType: 'POST',
        body: JSON.stringify({ name: 'Test' }),
      });
    });

    expect(mockGetData).toHaveBeenCalledWith({
      body: JSON.stringify({ name: 'Test' }),
      url: '/api/items',
      method: 'POST',
      signal: expect.any(AbortSignal),
    });
    expect(result.current.data).toEqual(mockData);
  });

  it('calls deleteData for DELETE requests', async () => {
    const mockData = { deleted: true };
    mockDeleteData.mockResolvedValue(mockData);

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test/1',
        requestType: 'DELETE',
      });
    });

    expect(mockDeleteData).toHaveBeenCalledWith({ url: '/api/test/1' });
    expect(result.current.data).toEqual(mockData);
  });

  it('handles thrown string error (covers line 54)', async () => {
    mockGetData.mockRejectedValue('plain string error');
    const failureCb = jest.fn();

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
        failureCb,
      });
    });

    expect(result.current.error).toBeTruthy();
    expect(failureCb).toHaveBeenCalled();
  });

  it('uses .error property when thrown object has no .message (covers line 56)', async () => {
    const errorObj = { error: 'api error message' };
    mockGetData.mockRejectedValue(errorObj);
    const failureCb = jest.fn();

    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({
        url: '/api/test',
        requestType: 'GET',
        failureCb,
      });
    });

    expect(result.current.error).toBeTruthy();
    expect(failureCb).toHaveBeenCalled();
  });

  it('resets error to null on new request', async () => {
    // First request fails
    mockGetData.mockRejectedValueOnce(new Error('fail'));
    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({ url: '/api/test', requestType: 'GET' });
    });
    expect(result.current.error).toBeTruthy();

    // Second request succeeds
    mockGetData.mockResolvedValue({ ok: true });
    await act(async () => {
      await result.current.fireRequest({ url: '/api/test', requestType: 'GET' });
    });
    expect(result.current.error).toBeNull();
  });

  // SHIELD: the Telemetry list showed the browser's "signal is aborted without
  // reason" verbatim when a read ran past the client timeout.
  it('never shows the raw abort text: an aborted read is the friendly sentence', async () => {
    const abort = Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError' });
    mockGetData.mockRejectedValueOnce(abort);
    const failureCb = jest.fn();
    const { result } = renderHook(() => useFetchWrapper());

    await act(async () => {
      await result.current.fireRequest({ url: '/api/telemetry/request', requestType: 'POST', failureCb });
    });

    expect(result.current.error).toBe('This took too long to load. Try a shorter range.');
    expect(String(result.current.error)).not.toMatch(/signal is aborted/i);
    expect(failureCb).toHaveBeenCalledWith('This took too long to load. Try a shorter range.');
  });

  it('maps an error body carrying abort or engine text to a friendly sentence', async () => {
    mockGetData.mockResolvedValueOnce({ err: 'signal is aborted without reason' });
    const { result } = renderHook(() => useFetchWrapper());
    await act(async () => {
      await result.current.fireRequest({ url: '/api/telemetry/request', requestType: 'POST' });
    });
    expect(result.current.error).toBe('This took too long to load. Try a shorter range.');

    mockGetData.mockResolvedValueOnce({
      err: 'Code: 159. DB::Exception: Timeout exceeded: elapsed 60.1 seconds, maximum: 60. (TIMEOUT_EXCEEDED)',
    });
    await act(async () => {
      await result.current.fireRequest({ url: '/api/telemetry/request', requestType: 'POST' });
    });
    expect(result.current.error).toBe('This range is too large to load. Try a shorter range.');

    mockGetData.mockResolvedValueOnce({ err: 'Code: 62. DB::Exception: Syntax error: failed at position 8. (SYNTAX_ERROR)' });
    await act(async () => {
      await result.current.fireRequest({ url: '/api/telemetry/request', requestType: 'POST' });
    });
    expect(result.current.error).toBe('Telemetry could not be loaded. Try again, or a shorter range.');
  });

  it('reports a request in flight and cancels it on request', async () => {
    let seenSignal: AbortSignal | undefined;
    mockGetData.mockImplementationOnce(
      ({ signal }: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          seenSignal = signal;
          signal?.addEventListener('abort', () => {
            const { TelemetryRequestCancelled } = jest.requireActual('@/utils/telemetry-error');
            reject(new TelemetryRequestCancelled());
          });
        }) as any
    );
    const { result } = renderHook(() => useFetchWrapper());

    let pending: Promise<unknown> = Promise.resolve();
    act(() => {
      pending = result.current.fireRequest({ url: '/api/telemetry/request', requestType: 'POST' });
    });
    expect(result.current.isPending).toBe(true);
    expect(typeof result.current.startedAt).toBe('number');

    await act(async () => {
      result.current.cancel();
      await pending;
    });

    expect(seenSignal?.aborted).toBe(true);
    expect(result.current.isPending).toBe(false);
    expect(result.current.error).toBe('Search canceled. Change the range or filters, or try again.');
  });
});
