'use strict';

document.addEventListener('DOMContentLoaded', () => {
  initBookmarksPage();
});

async function initBookmarksPage() {
  if (window.NoorAuth && typeof window.NoorAuth.restoreSession === 'function') {
    await window.NoorAuth.restoreSession();
  }
  await loadBookmarks();
  initAccountActions();
}

function getLocalBookmarks() {
  try {
    const raw = JSON.parse(localStorage.getItem('nq_local_bookmarks') || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch (_e) {
    return [];
  }
}

async function loadBookmarks() {
  const container = document.getElementById('bm-list');
  if (!container) return;

  const localBMs = getLocalBookmarks();
  const combined = [...localBMs];
  const isAuthed = window.NoorAuth && window.NoorAuth.isAuthenticated();

  if (isAuthed) {
    try {
      const res = await window.authFetch(`${window.API_BASE}/bookmarks/`);
      if (res.ok) {
        const data = await res.json();
        if (data && Array.isArray(data.results)) {
          data.results.forEach((bm) => {
            if (
              !combined.some((c) => c.surah_number === bm.surah_number && c.ayah_number === bm.ayah_number)
            ) {
              combined.push(bm);
            }
          });
        }
      }
    } catch (_e) {
      // Offline / network error falls back cleanly to local bookmarks
    }
  }

  if (combined.length === 0) {
    renderEmptyBookmarks(container, 'No Bookmarks Yet');
    return;
  }

  container.innerHTML = '';
  combined.forEach((bm) => {
    const isLocal = String(bm.id).startsWith('local_');
    const card = document.createElement('div');
    card.className = 'bm-card';
    card.id = `bm-${bm.id}`;

    const info = document.createElement('div');
    info.className = 'bm-info';

    const title = document.createElement('div');
    title.className = 'bm-title';
    title.textContent = `Surah ${bm.surah_number}, Ayah ${bm.ayah_number} `;

    const badge = document.createElement('span');
    badge.className = `bm-badge ${isLocal ? 'bm-badge--local' : 'bm-badge--synced'}`;
    badge.textContent = isLocal ? '📱 Local' : '☁ Synced';
    title.appendChild(badge);

    const meta = document.createElement('div');
    meta.className = 'bm-meta';
    meta.textContent = `Saved on: ${new Date(bm.created_at || Date.now()).toLocaleDateString()}`;
    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'bm-actions';

    const readBtn = document.createElement('button');
    readBtn.className = 'bm-btn';
    readBtn.type = 'button';
    readBtn.setAttribute('aria-label', `Read Surah ${bm.surah_number} Ayah ${bm.ayah_number}`);
    readBtn.textContent = 'Read';
    readBtn.addEventListener('click', () => {
      window.location.href = `quran.html?surah=${Number(bm.surah_number)}#ay${Number(bm.ayah_number)}`;
    });

    const delBtn = document.createElement('button');
    delBtn.className = 'bm-btn del';
    delBtn.type = 'button';
    delBtn.setAttribute('aria-label', `Delete Surah ${bm.surah_number} Ayah ${bm.ayah_number}`);
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', () => {
      deleteBM(bm.id, Number(bm.surah_number), Number(bm.ayah_number));
    });

    actions.append(readBtn, delBtn);
    card.append(info, actions);
    container.appendChild(card);
  });
}

function renderEmptyBookmarks(container, title) {
  container.innerHTML = window.getEmptyStateHTML({
    icon: '🔖',
    title,
    description: 'Save your favorite verses while reading to revisit them anytime.',
    actionText: 'Explore Quran',
    actionName: 'go-quran',
  });
}

async function deleteBM(id, s, a) {
  try {
    const localBMs = getLocalBookmarks().filter(
      (b) => !(b.id === id || (b.surah_number === s && b.ayah_number === a))
    );
    localStorage.setItem('nq_local_bookmarks', JSON.stringify(localBMs));
  } catch (e) {
    console.warn('Failed to update local bookmarks after deletion:', e);
  }

  if (window.NoorAuth && window.NoorAuth.isAuthenticated() && !String(id).startsWith('local_')) {
    try {
      await window.authFetch(`${window.API_BASE}/bookmarks/${encodeURIComponent(id)}/`, { method: 'DELETE' });
    } catch (e) {
      console.warn('Failed to delete bookmark on server:', e);
    }
  }

  const item = document.getElementById(`bm-${id}`);
  if (item) item.remove();
  if (typeof window.showToast === 'function') window.showToast('Bookmark deleted', 'info');

  if (document.querySelectorAll('.bm-card').length === 0) {
    const container = document.getElementById('bm-list');
    if (container) renderEmptyBookmarks(container, 'No Bookmarks Left');
  }
}

function extractApiError(data, fallback) {
  if (!data || typeof data !== 'object') return fallback;
  if (Array.isArray(data.error) && data.error.length) return data.error.join(' ');
  if (typeof data.error === 'string' && data.error) return data.error;
  if (typeof data.detail === 'string' && data.detail) return data.detail;
  return fallback;
}

async function loadAccountProfile() {
  const metaEl = document.getElementById('accountProfileMeta');
  if (!metaEl || !window.NoorAuth || !window.NoorAuth.isAuthenticated()) return;
  try {
    const res = await window.authFetch(`${window.API_BASE}/auth/me/`);
    if (!res.ok) return;
    const me = await res.json();
    if (!me || !me.username) return;
    metaEl.textContent = '';
    const text1 = document.createTextNode('Signed in as ');
    const strong = document.createElement('strong');
    strong.textContent = `@${me.username}`;
    const details = [`${Number(me.bookmarks_count || 0)} synced`];
    if (me.date_joined) {
      details.push(`joined ${new Date(me.date_joined).toLocaleDateString()}`);
    }
    const text2 = document.createTextNode(` (${details.join(' · ')})`);
    metaEl.append(text1, strong, text2);
  } catch (_e) {
    /* keep static username fallback */
  }
}

function initAccountActions() {
  loadAccountProfile();

  const pwForm = document.getElementById('changePasswordForm');
  if (pwForm) {
    pwForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const oldPassword = document.getElementById('oldPassword')?.value || '';
      const newPassword = document.getElementById('newPassword')?.value || '';
      const msgEl = document.getElementById('pwMsg');
      const btn = document.getElementById('changePwBtn');
      const showPwStatus = (text, ok) => {
        if (!msgEl) return;
        msgEl.textContent = text;
        msgEl.className = `${ok ? 'auth-success' : 'auth-error'} show mt-10`;
      };

      if (!oldPassword || !newPassword) {
        showPwStatus('Please enter both your current password and a new password.', false);
        return;
      }
      if (newPassword.length < 8 || newPassword.length > 128 || oldPassword.length > 128) {
        showPwStatus('New password must be between 8 and 128 characters long.', false);
        return;
      }
      if (oldPassword === newPassword) {
        showPwStatus('New password must be different from your current password.', false);
        return;
      }

      if (btn) btn.disabled = true;
      try {
        const res = await window.authFetch(`${window.API_BASE}/auth/password/change/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.access) {
          if (window.NoorAuth) {
            window.NoorAuth.setSession({
              access: data.access,
              username: window.NoorAuth.getUsername(),
            });
          }
          pwForm.reset();
          showPwStatus('Password updated cleanly across sessions.', true);
          if (typeof window.showToast === 'function') window.showToast('Password updated', 'success');
        } else {
          showPwStatus(extractApiError(data, 'Could not update password.'), false);
        }
      } catch (_err) {
        showPwStatus('Network error while updating password.', false);
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  const delForm = document.getElementById('deleteAccountForm');
  if (delForm) {
    delForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const password = document.getElementById('deletePassword')?.value || '';
      const errEl = document.getElementById('deleteMsg');
      const btn = document.getElementById('deleteAcctBtn');
      const showDelErr = (text) => {
        if (!errEl) return;
        errEl.textContent = text;
        errEl.className = 'auth-error show mt-10';
      };

      if (!password || password.length > 128) {
        showDelErr('Please enter your current password to confirm account deletion.');
        return;
      }

      if (btn) btn.disabled = true;
      try {
        const res = await window.authFetch(`${window.API_BASE}/auth/me/`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        if (res.status === 204 || res.ok) {
          if (window.NoorAuth) window.NoorAuth.clearSession();
          if (typeof window.showToast === 'function') window.showToast('Account deleted', 'info');
          window.location.href = '../index.html';
        } else {
          const data = await res.json().catch(() => ({}));
          showDelErr(extractApiError(data, 'Incorrect password or session expired.'));
          if (btn) btn.disabled = false;
        }
      } catch (_err) {
        showDelErr('Network error while deleting account.');
        if (btn) btn.disabled = false;
      }
    });
  }
}
