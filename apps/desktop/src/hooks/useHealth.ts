import { useEffect, useState } from 'react';
import { request } from '../services/api';

interface Health { status: string; model_status: string; model_error: string | null; model_device: string | null }
export function useHealth() {
  const [status, setStatus] = useState<'connecting' | 'online' | 'offline'>('connecting');
  const [model, setModel] = useState<Health | null>(null);
  useEffect(() => {
    let active = true;
    const check = () => request<Health>('/api/health')
      .then(result => { if (active) { setStatus('online'); setModel(result); } })
      .catch(() => { if (active) setStatus('offline'); });
    void check();
    const timer = setInterval(() => void check(), 5000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  return { status, model };
}
