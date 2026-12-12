import { useHealth } from './hooks/useHealth';
import { LibrariesPage } from './pages/LibrariesPage';
import { useState } from 'react';
import type { Library, Photo } from './types/api';
import { LibraryPage } from './pages/LibraryPage';
import { SettingsPage } from './pages/SettingsPage';
import { DevelopPage } from './pages/DevelopPage';

export default function App() {
  const health = useHealth();
  const [library, setLibrary] = useState<Library | null>(null);
  const [settings, setSettings] = useState(false);
  const [developing, setDeveloping] = useState<{ photo: Photo; photos: Photo[] } | null>(null);
  return <main className={developing && !settings ? 'shell wide' : 'shell'}>
    <header><strong>ShotCheck<span className="brand-dot">.</span></strong><div className="header-actions"><span className={`connection ${health.status}`} data-testid="health">{health.status === 'online' ? 'Local engine connected' : health.status === 'connecting' ? 'Connecting…' : 'Local engine offline'}</span>
      <button className="header-button" onClick={() => setSettings(true)} aria-current={settings ? 'page' : undefined}>Settings</button></div></header>
    {health.status === 'offline' && <p role="alert" className="error">Cannot connect to the local engine. Restart ShotCheck, or start the backend if you are developing.</p>}
    {health.model?.model_status === 'loading' && <p role="status" className="progress-panel">Preparing the local search model… First use downloads about 600 MB of model weights. Your photos stay on this Mac.</p>}
    {health.model?.model_error && <p className="error" role="alert">{health.model.model_error}</p>}
    {settings ? <SettingsPage onBack={() => setSettings(false)} /> :
      developing ? <DevelopPage key={developing.photo.id} photo={developing.photo} photos={developing.photos}
        onNavigate={photo => setDeveloping(d => d && { ...d, photo })} onBack={() => setDeveloping(null)} /> :
      library ? <LibraryPage key={library.id} initial={library} onBack={() => setLibrary(null)} onEdit={(photo, photos) => setDeveloping({ photo, photos })} /> : <LibrariesPage onOpen={setLibrary} />}
  </main>;
}
