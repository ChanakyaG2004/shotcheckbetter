import { useEffect, useRef, useState } from 'react';
import { getConfig } from '../services/api';

export function LocalImage({ path, alt, eager = false }: { path: string; alt: string; eager?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);
  const [src, setSrc] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (visible || !ref.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '300px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [visible]);
  useEffect(() => {
    if (!visible) return;
    const abort = new AbortController();
    let objectUrl = '';
    setSrc(''); setFailed(false);
    void getConfig().then(async config => {
      const response = await fetch(`${config.baseUrl}${path}`, {
        headers: config.token ? { Authorization: `Bearer ${config.token}` } : {}, signal: abort.signal,
      });
      if (!response.ok) throw new Error('Image unavailable');
      const blob = await response.blob();
      if (!abort.signal.aborted) { objectUrl = URL.createObjectURL(blob); setSrc(objectUrl); }
    }).catch(() => { if (!abort.signal.aborted) setFailed(true); });
    return () => { abort.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [path, visible]);
  return <div ref={ref} className="local-image">{src ? <img src={src} alt={alt} decoding="async" /> : <span>{failed ? 'Preview unavailable' : 'Loading…'}</span>}</div>;
}
