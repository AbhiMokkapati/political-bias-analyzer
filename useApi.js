import { useEffect, useState } from 'react';
import axios from 'axios';

// GET a JSON endpoint and track its state. Loading is *derived* (the stored
// result belongs to a different request key than the current one) rather than
// set synchronously inside the effect, and each effect run aborts its request
// on cleanup, so a slow older response can never overwrite a newer one.
// The last successful data stays available while the next request loads, so
// the page can dim instead of blanking out.
export function useApi(url, params, reloadToken = 0, fallbackError = 'Something went wrong.') {
  const key = JSON.stringify([url, params, reloadToken]);
  const [result, setResult] = useState({ key: null, data: undefined, error: null });

  useEffect(() => {
    const controller = new AbortController();
    axios.get(url, { params, signal: controller.signal })
      .then((res) => setResult({ key, data: res.data, error: null }))
      .catch((err) => {
        if (axios.isCancel(err)) return;
        console.error(`GET ${url} failed:`, err.message);
        setResult((prev) => ({ key, data: prev.data, error: err.response?.data?.error || fallbackError }));
      });
    return () => controller.abort();
    // `key` encodes url, params and reloadToken; `params` is a fresh object each
    // render, so depending on it directly would refetch on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const current = result.key === key;
  return {
    data: result.data,
    error: current ? result.error : null,
    loading: !current
  };
}
