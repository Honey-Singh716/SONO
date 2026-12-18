import { usePlayer } from '../state/PlayerContext';

export default function Settings() {
  const { settings, updateSettings } = usePlayer();

  return (
    <div className="page settings">
      <h1 className="page-title">Settings</h1>

      <section className="set-group">
        <h3>General</h3>
        <p className="dim">Your profile, uploads, playlists, favorites, listening history and preferences are synced with your private account database.</p>
      </section>

      <section className="set-group">
        <h3>Keyboard shortcuts</h3>
        <p className="dim">Shortcuts are available when focus is not inside a text field or control.</p>
        <ul className="shortcut-list">
          <li><kbd>Space</kbd><span>Play or pause</span></li>
          <li><kbd>← / →</kbd><span>Seek backward or forward 5 seconds</span></li>
          <li><kbd>↑ / ↓</kbd><span>Adjust volume</span></li>
          <li><kbd>N / P</kbd><span>Next or previous track</span></li>
          <li><kbd>S / R</kbd><span>Toggle shuffle or cycle repeat</span></li>
          <li><kbd>/</kbd><span>Open search</span></li>
        </ul>
      </section>

      <section className="set-group">
        <h3>Playback</h3>
        <label className="set-row">
          <span>Volume</span>
          <input type="range" min={0} max={1} step={0.01} value={settings.volume}
            onChange={(e) => updateSettings({ volume: parseFloat(e.target.value) })} />
        </label>
        <label className="set-row">
          <span>Shuffle by default</span>
          <input type="checkbox" checked={settings.shuffle} onChange={(e) => updateSettings({ shuffle: e.target.checked })} />
        </label>
        <label className="set-row">
          <span>Default repeat</span>
          <select value={settings.repeat} onChange={(e) => updateSettings({ repeat: e.target.value as typeof settings.repeat })}>
            <option value="off">Off</option>
            <option value="all">All</option>
            <option value="one">One</option>
          </select>
        </label>
        <label className="set-row">
          <span>Audio quality</span>
          <select value={settings.quality} onChange={(e) => updateSettings({ quality: e.target.value as typeof settings.quality })}>
            <option value="auto">Auto</option>
            <option value="high">High</option>
            <option value="low">Data saver</option>
          </select>
        </label>
      </section>

      <section className="set-group">
        <h3>Lyrics</h3>
        <label className="set-row">
          <span>Lyrics</span>
          <input type="checkbox" checked={settings.lyricsOn} onChange={(e) => updateSettings({ lyricsOn: e.target.checked })} />
        </label>
        <label className="set-row">
          <span>Preparation wait · {settings.lyricsPrepareTimeoutMs} ms</span>
          <input
            type="range"
            min={0}
            max={3000}
            step={100}
            value={settings.lyricsPrepareTimeoutMs}
            onChange={(e) => updateSettings({ lyricsPrepareTimeoutMs: Number(e.target.value) })}
          />
        </label>
        <p className="dim" style={{ fontSize: 12 }}>
          Playback waits briefly for matching lyrics, then continues without them if needed. Untimed lyrics are never assigned estimated timestamps.
        </p>
      </section>

      <section className="set-group">
        <h3>Visualization</h3>
        <label className="set-row">
          <span>Visual effects</span>
          <input type="checkbox" checked={settings.effectsOn} onChange={(e) => updateSettings({ effectsOn: e.target.checked })} />
        </label>
        <label className="set-row">
          <span>Show up next</span>
          <input type="checkbox" checked={settings.showUpNext} onChange={(e) => updateSettings({ showUpNext: e.target.checked })} />
        </label>
        <label className="set-row">
          <span>Motion intensity</span>
          <input type="range" min={0} max={1} step={0.05} value={settings.intensity}
            onChange={(e) => updateSettings({ intensity: parseFloat(e.target.value) })} />
        </label>
        <label className="set-row">
          <span>Particle density</span>
          <input type="range" min={0} max={1} step={0.05} value={settings.particleDensity}
            onChange={(e) => updateSettings({ particleDensity: parseFloat(e.target.value) })} />
        </label>
        <label className="set-row">
          <span>Accent colour</span>
          <input type="color" value={settings.accent} onChange={(e) => updateSettings({ accent: e.target.value })} />
        </label>
      </section>

      <section className="set-group">
        <h3>Animation adaptation</h3>
        <p className="dim" style={{ fontSize: 12, marginTop: -6 }}>
          Each song is analysed offline (tempo, sections, energy, dynamics) and every
          template adapts its pacing to the music — not just a global speed slider.
        </p>
        <label className="set-row">
          <span>Adaptation mode</span>
          <select value={settings.adaptMode} onChange={(e) => updateSettings({ adaptMode: e.target.value as typeof settings.adaptMode })}>
            <option value="auto">Auto (recommended)</option>
            <option value="subtle">Subtle</option>
            <option value="energetic">Energetic</option>
            <option value="manual">Manual</option>
          </select>
        </label>
        {settings.adaptMode === 'auto' && (
          <label className="set-row">
            <span>Max intensity</span>
            <input type="range" min={0.3} max={1} step={0.05} value={settings.adaptMax}
              onChange={(e) => updateSettings({ adaptMax: parseFloat(e.target.value) })} />
          </label>
        )}
        {settings.adaptMode === 'manual' && (
          <>
            <label className="set-row">
              <span>Speed</span>
              <input type="range" min={0.4} max={1.8} step={0.05} value={settings.manualSpeed}
                onChange={(e) => updateSettings({ manualSpeed: parseFloat(e.target.value) })} />
            </label>
            <label className="set-row">
              <span>Intensity</span>
              <input type="range" min={0} max={1} step={0.05} value={settings.manualIntensity}
                onChange={(e) => updateSettings({ manualIntensity: parseFloat(e.target.value) })} />
            </label>
          </>
        )}
      </section>

      <section className="set-group">
        <h3>About Songwrap</h3>
        <p className="dim">
          Songwrap plays audio locally in your browser. Uploaded files and preferences are
          stored on this device. Uploads are sent to Groq only when you explicitly consent
          to transcription. Visuals are generated in real time from Web Audio analysis.
        </p>
      </section>
    </div>
  );
}
