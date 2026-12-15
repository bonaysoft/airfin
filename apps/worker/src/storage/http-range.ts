export async function readHttpRange(
  fetchFn: typeof fetch,
  url: string,
  offset: number,
  length: number,
  headers = new Headers(),
): Promise<Uint8Array | null> {
  const end = offset + length - 1;
  headers.set('Range', `bytes=${offset}-${end}`);
  const response = await fetchFn(url, { headers });
  const range = response.headers.get('content-range')?.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/);
  if (response.status !== 206 || !response.body || !range ||
      Number(range[1]) !== offset || Number(range[2]) !== end) {
    await response.body?.cancel();
    return null;
  }

  const body = response.body.getReader();
  const bytes = new Uint8Array(length);
  let received = 0;
  try {
    for (;;) {
      const { value, done } = await body.read();
      if (done) return received === length ? bytes : null;
      if (received + value.length > length) return null;
      bytes.set(value, received);
      received += value.length;
    }
  } finally {
    await body.cancel();
  }
}
