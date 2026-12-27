// Microsoft account state chip for the topbar.
// Shows only nickname / UUID / status: tokens never reach the UI.
// States: :focus-visible, :hover (fine pointers), :active, :disabled are
// defined in styles.css.
const OFFLINE_UUID = '00000000-0000-0000-0000-000000000000';

function shortUuid(uuid) {
  if (typeof uuid !== 'string' || uuid.length < 8) return '--------';
  return `${uuid.slice(0, 4)}…${uuid.slice(-4)}`;
}

function safeSkinUrl(url) {
  return typeof url === 'string' && /^(data:image\/|blob:)/.test(url) ? url : null;
}

function initials(name) {
  const clean = typeof name === 'string' ? name.trim() : '';
  if (!clean) return '?';
  return clean.slice(0, 2).toUpperCase();
}

export default function AccountChip({
  authState = 'signed_out',
  profile = null,
  authMode = null,
  error = '',
  compact = false,
  onSignIn,
  onSignOut,
  onRetry,
}) {
  const offline = authMode === 'OFFLINE' || profile?.offline === true;
  const uuid = typeof profile?.id === 'string' ? profile.id : OFFLINE_UUID;
  const state = ['signed_out', 'signing_in', 'signed_in', 'error'].includes(authState)
    ? authState
    : 'error';
  const skinUrl = safeSkinUrl(profile?.skinUrl);

  let name = 'SIGNED OUT';
  let meta = offline ? 'OFFLINE' : 'MICROSOFT';
  let action = null;

  if (state === 'signing_in') {
    name = 'SIGNING IN';
    meta = 'AUTH SERVICE';
    action = (
      <button type="button" className="account-action" disabled aria-label="Signing in">
        <span className="account-spinner" aria-hidden="true" />
        WAIT
      </button>
    );
  } else if (state === 'signed_in') {
    name = profile?.name || 'PLAYER';
    meta = offline ? 'OFFLINE' : 'MICROSOFT';
    action = (
      <button type="button" className="account-action" data-jelly="1" onClick={onSignOut}>
        SIGN OUT
      </button>
    );
  } else if (state === 'error') {
    name = 'AUTH ERROR';
    meta = error || 'E_AUTH';
    action = (
      <button type="button" className="account-action" data-jelly="1" onClick={onRetry}>
        RETRY
      </button>
    );
  } else {
    action = (
      <button type="button" className="account-action" data-jelly="1" onClick={onSignIn}>
        {offline ? 'OFFLINE' : 'SIGN IN'}
      </button>
    );
  }

  return (
    <div
      className={`account-chip${compact ? ' account-chip--compact' : ''}`}
      data-state={state}
      data-mode={offline ? 'OFFLINE' : 'MICROSOFT'}
      aria-label={`Account: ${name}${state === 'signed_in' ? `, ${uuid}` : ''}`}
    >
      <span className="account-avatar" aria-hidden="true">
        {state === 'signed_in' && skinUrl ? (
          <img className="account-avatar-img" src={skinUrl} alt="" decoding="async" />
        ) : (
          initials(state === 'signed_in' ? name : state === 'error' ? '!' : '?')
        )}
      </span>
      <span className="account-copy">
        <span className="account-name">{name}</span>
        <span className="account-meta">
          <span>{meta}</span>
          {state === 'signed_in' && !compact && (
            <>
              <span className="account-sep" aria-hidden="true">
                {' '}
                //{' '}
              </span>
              <code className="account-uuid-full" title={uuid}>
                {uuid}
              </code>
              <code className="account-uuid-short" title={uuid}>
                {shortUuid(uuid)}
              </code>
            </>
          )}
        </span>
      </span>
      {action}
    </div>
  );
}
