// Calendar shared constants, categories, colors, and safe DOM/date helpers

export const CATEGORY_STYLES = {
    'Meeting': { bg: '#eef2ff', border: '#6366f1', text: '#312e81', icon: 'users' },
    'Task Deadline': { bg: '#fef3c7', border: '#f59e0b', text: '#78350f', icon: 'check-square' },
    'Milestone': { bg: '#ede9fe', border: '#8b5cf6', text: '#4c1d95', icon: 'flag' },
    'Sprint': { bg: '#e0f2fe', border: '#0284c7', text: '#0c4a6e', icon: 'zap' },
    'Review': { bg: '#fae8ff', border: '#d946ef', text: '#701a75', icon: 'eye' },
    'Training': { bg: '#ccfbf1', border: '#14b8a6', text: '#134e4a', icon: 'book-open' },
    'Holiday': { bg: '#ecfdf5', border: '#059669', text: '#065f46', icon: 'sun' },
    'Team Event': { bg: '#e0e7ff', border: '#4f46e5', text: '#1e1b4b', icon: 'sparkles' },
    'Personal Event': { bg: '#ecfdf5', border: '#10b981', text: '#065f46', icon: 'user' },
    'Organization Event': { bg: '#e4e2fd', border: '#3b2fd9', text: '#14123d', icon: 'building-2' },
    'Workspace Event': { bg: '#f1f5f9', border: '#64748b', text: '#1e293b', icon: 'folder' }
};

export function loadHolidayVisibilityPrefs() {
    const uid = (JSON.parse(localStorage.getItem('user') || '{}').id || JSON.parse(localStorage.getItem('user') || '{}')._id || 'anon').toString();
    try {
        const raw = localStorage.getItem(`nx_cal_holiday_prefs_${uid}`);
        if (raw) {
            return { public: true, regional: true, company: true, optional: false, ...JSON.parse(raw) };
        }
    } catch { /* ignore */ }
    return { public: true, regional: true, company: true, optional: false };
}

export function saveHolidayVisibilityPrefs(prefs) {
    const uid = (calendarState.currentUser.id || calendarState.currentUser._id || 'anon').toString();
    try {
        localStorage.setItem(`nx_cal_holiday_prefs_${uid}`, JSON.stringify(prefs));
    } catch { /* ignore */ }
}

export const calendarState = {
    calendar: null,
    currentUser: JSON.parse(localStorage.getItem('user') || '{}'),
    workspaces: [],
    departments: [],
    users: [],
    workingHours: null,
    holidayConfig: null,
    holidayVisibility: loadHolidayVisibilityPrefs(),
    activeEvents: [],
    filters: {
        scope: 'all',
        workspaceId: 'ALL',
        departmentId: 'ALL',
        category: 'ALL',
        ownership: 'all',
        rsvp: 'all',
        includeTasks: true,
        search: ''
    },
    miniCalDate: new Date()
};

export function getUserId() {
    return (calendarState.currentUser.id || calendarState.currentUser._id || '').toString();
}

export function isAdmin() {
    return calendarState.currentUser.role === 'Admin' || calendarState.currentUser.role === 'Super Admin';
}

export function getLocalTimezone() {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function toLocalInputValue(dateVal, tz = getLocalTimezone()) {
    if (!dateVal) return '';
    if (window.luxon?.DateTime) {
        return window.luxon.DateTime.fromJSDate(new Date(dateVal), { zone: tz }).toFormat("yyyy-MM-dd'T'HH:mm");
    }
    const d = new Date(dateVal);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export function formatReadableDateTime(dateVal, tz = getLocalTimezone()) {
    if (!dateVal) return '—';
    if (window.luxon?.DateTime) {
        return window.luxon.DateTime.fromJSDate(new Date(dateVal), { zone: tz }).toFormat('ccc, LLL d · h:mm a');
    }
    return new Date(dateVal).toLocaleString();
}

export function renderEmptyIllustration(container, symbolId, title, subtitle) {
    container.replaceChildren();
    const wrap = document.createElement('div');
    wrap.className = 'py-3 px-2 text-center';
    wrap.innerHTML = `<svg viewBox="0 0 220 132" class="mx-auto h-20 w-32 mb-1.5" aria-hidden="true"><use href="/images/calendar-characters.svg#${symbolId}" width="220" height="132"/></svg>`;
    const h = document.createElement('p');
    h.className = 'text-xs font-medium text-ink';
    h.textContent = title;
    const p = document.createElement('p');
    p.className = 'text-[11px] text-slate-400 mt-0.5';
    p.textContent = subtitle;
    wrap.append(h, p);
    container.appendChild(wrap);
}

export function showToast(msg) {
    if (typeof window.showSuccessToast === 'function') {
        window.showSuccessToast(msg);
    }
}
