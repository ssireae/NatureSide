import {
  Home, Search, Library, History, BarChart3, Users, Compass, ArrowDownCircle, RefreshCw, Settings, Coffee, Star,
} from 'lucide-react';
import { isElectron } from '../utils/platform';

export default function Sidebar({
  expanded = false,
  onSyncClick,
  isSyncing,
  recentCount,
  activeDownloadsCount = 0,
  remoteGuests = 0,
  togetherLive = false,
  currentView,
  setCurrentView,
  ltActive = false,
  onOpenSettings,
  settingsOpen = false,
  onOpenSupport,
  onOpenFeedback,
}) {
  const navItems = [
    ...(isElectron ? [{ id: 'home', label: 'Home', icon: Home }, { id: 'search', label: 'Search', icon: Search }] : []),
    { id: 'library', label: 'Library', icon: Library },
    ...(isElectron ? [{ id: 'explore', label: 'Explore', icon: Compass }] : []),
    { id: 'recent', label: 'History', icon: History, badge: recentCount > 0 ? recentCount : null },
    { id: 'stats', label: 'Statistics', icon: BarChart3 },
    ...(isElectron ? [{ id: 'jam', label: 'Together', icon: Users, badge: remoteGuests > 0 ? remoteGuests : null, dot: togetherLive || ltActive }] : []),
  ];

  const renderRailButton = ({ id, label, icon: Icon, badge, dot, isBottom = false }) => {
    const active = currentView === id || (id === 'home' && currentView === 'detail');
    return (
      <button
        key={id}
        type="button"
        onClick={() => setCurrentView(id)}
        title={expanded ? undefined : label}
        className={`group w-full flex m3-transition cursor-pointer ${
          expanded
            ? 'flex-row items-center gap-3 px-3.5 py-2.5 rounded-full'
            : 'flex-col items-center gap-1 py-1.5 rounded-2xl'
        }`}
        style={
          expanded && active
            ? {
                background: 'var(--md-secondary-container)',
                color: 'var(--md-on-secondary-container)',
              }
            : { color: active ? 'var(--md-on-surface)' : 'var(--md-on-surface-variant)' }
        }
      >
        {/* Collapsed M3 active pill indicator around icon */}
        <div
          className={`relative flex items-center justify-center m3-transition ${
            expanded ? 'w-5 h-5' : 'w-14 h-8 rounded-full group-hover:bg-white/[0.06]'
          }`}
          style={
            !expanded && active
              ? {
                  background: 'var(--md-secondary-container)',
                  color: 'var(--md-on-secondary-container)',
                }
              : undefined
          }
        >
          <Icon size={expanded ? 19 : 20} strokeWidth={active ? 2.3 : 1.9} />
          {!expanded && badge ? (
            <span
              className="absolute -top-0.5 right-1.5 min-w-[16px] h-4 px-1 rounded-full text-[9px] font-bold flex items-center justify-center tabular-nums"
              style={{
                background: isBottom ? 'var(--md-primary)' : 'var(--md-primary-container)',
                color: isBottom ? 'var(--md-on-primary)' : 'var(--md-on-primary-container)',
              }}
            >
              {badge > 99 ? '99+' : badge}
            </span>
          ) : null}
          {!expanded && dot && (
            <span
              className={`absolute top-1.5 right-3 w-2 h-2 rounded-full ${
                ltActive || togetherLive ? 'bg-emerald-400 animate-pulse' : 'bg-white/25'
              }`}
            />
          )}
        </div>

        <span
          className={`${
            expanded ? 'text-[13px] font-semibold flex-1 text-left truncate' : 'text-[11px] font-medium leading-tight tracking-tight truncate max-w-[72px]'
          }`}
          style={{
            color: active ? 'var(--md-on-surface)' : 'var(--md-on-surface-variant)',
            fontWeight: active ? 600 : 500,
          }}
        >
          {label}
        </span>

        {expanded && badge ? (
          <span
            className="px-2 py-0.5 rounded-full text-[10px] font-semibold tabular-nums"
            style={{
              background: isBottom ? 'var(--md-primary)' : 'var(--md-surface-container-highest)',
              color: isBottom ? 'var(--md-on-primary)' : 'var(--md-on-surface)',
            }}
          >
            {badge}
          </span>
        ) : null}

        {expanded && dot && (
          <span className={`w-2 h-2 rounded-full ${ltActive || togetherLive ? 'bg-emerald-400 animate-pulse' : 'bg-white/25'}`} />
        )}
      </button>
    );
  };

  return (
    <aside
      aria-label="Primary Navigation Rail"
      className={`shrink-0 h-full flex flex-col justify-between py-2 px-2 transition-[width] duration-300 ease-out select-none ${
        expanded ? 'w-[216px]' : 'w-[80px]'
      }`}
      style={{ background: 'var(--md-surface-container)' }}
    >
      <nav className="flex flex-col gap-1 overflow-y-auto scrollbar-none">
        {navItems.map((item) => renderRailButton(item))}
      </nav>

      {/* Bottom Downloads + Sync actions */}
      {isElectron && (
        <div className="flex flex-col gap-1.5 pt-2 border-t border-white/[0.06]">
          {renderRailButton({
            id: 'downloads',
            label: 'Downloads',
            icon: ArrowDownCircle,
            badge: activeDownloadsCount > 0 ? activeDownloadsCount : null,
            isBottom: true,
          })}

          {(onOpenSettings || onOpenSupport || onOpenFeedback) && (
            <div className={`flex items-center gap-1 ${expanded ? 'w-full' : 'flex-col w-full'}`}>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={() => onOpenSettings('appearance')}
                  title="Settings (Ctrl+,)"
                  className={`flex items-center gap-3 rounded-full text-xs font-medium m3-transition cursor-pointer hover:bg-white/[0.08] ${
                    expanded ? 'flex-1 min-w-0 px-3.5 py-2.5 justify-start' : 'w-12 h-9 mx-auto justify-center'
                  }`}
                  style={{
                    background: settingsOpen ? 'var(--md-secondary-container)' : 'transparent',
                    color: settingsOpen ? 'var(--md-on-secondary-container)' : 'var(--md-on-surface-variant)',
                  }}
                >
                  <Settings size={17} className="shrink-0" />
                  {expanded && <span className="truncate">Settings</span>}
                </button>
              )}

              {(onOpenSupport || onOpenFeedback) && (
                <div className={`flex items-center gap-1 ${expanded ? 'shrink-0' : 'justify-center w-full'}`}>
                  {onOpenSupport && (
                    <button
                      type="button"
                      onClick={onOpenSupport}
                      title="Buy Me a Coffee"
                      aria-label="Buy Me a Coffee"
                      className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] m3-transition cursor-pointer shrink-0"
                      style={{ color: 'var(--md-primary)' }}
                    >
                      <Coffee size={15} />
                    </button>
                  )}
                  {onOpenFeedback && (
                    <button
                      type="button"
                      onClick={onOpenFeedback}
                      title="Rate NatureSide"
                      aria-label="Rate NatureSide"
                      className="w-8 h-8 rounded-full flex items-center justify-center hover:bg-white/[0.08] m3-transition cursor-pointer shrink-0"
                      style={{ color: 'var(--md-on-surface-variant)' }}
                    >
                      <Star size={15} />
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={onSyncClick}
            disabled={isSyncing}
            title="Sync YouTube Music Liked Songs"
            className={`w-full flex items-center justify-center gap-2 rounded-full font-semibold m3-transition cursor-pointer disabled:opacity-50 hover:brightness-110 active:scale-95 ${
              expanded ? 'py-2.5 px-4 text-xs' : 'w-12 h-10 mx-auto text-[11px]'
            }`}
            style={{
              background: 'var(--md-primary-container)',
              color: 'var(--md-on-primary-container)',
            }}
          >
            <RefreshCw size={15} className={isSyncing ? 'animate-spin' : ''} />
            {expanded && <span>{isSyncing ? 'Syncing...' : 'Sync Liked'}</span>}
          </button>
        </div>
      )}
    </aside>
  );
}
