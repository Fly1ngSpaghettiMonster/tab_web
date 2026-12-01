import { useEffect, useState } from 'react';

const REFRESH_MS = 60_000;
const TIMEOUT_MS = 10_000;

const WEB_VERSION: string = import.meta.env.VITE_APP_VERSION || 'dev';

/** Last answer of the API, so switching screens doesn't flash "–". */
let lastApiVersion: string | null = null;

async function fetchApiVersion(signal: AbortSignal): Promise<string | null> {
  try {
    const res = await fetch('/health', { cache: 'no-store', signal });
    if (res.status !== 200) return null;
    const version: unknown = (await res.json())?.version;
    return typeof version === 'string' && version ? version : null;
  } catch {
    return null;
  }
}

/** Version reported by the API's /health, on load and every minute; null while unknown. */
function useApiVersion(): string | null {
  const [version, setVersion] = useState(lastApiVersion);
  useEffect(() => {
    let request: AbortController | undefined;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const load = async () => {
      const current = new AbortController();
      request = current;
      timeout = setTimeout(() => current.abort(), TIMEOUT_MS);
      const result = await fetchApiVersion(current.signal);
      if (stopped) return;
      clearTimeout(timeout);
      lastApiVersion = result;
      setVersion(result);
    };
    load();
    const interval = setInterval(load, REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(interval);
      clearTimeout(timeout);
      request?.abort();
    };
  }, []);
  return version;
}

/** The running versions of website and API, as a faint mark. Every screen shows exactly one. */
export function VersionMark() {
  const api = useApiVersion();
  return (
    <div className="version-mark">
      web {WEB_VERSION} · api {api ?? '–'}
    </div>
  );
}
