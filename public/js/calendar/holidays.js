// Organization Holidays Sidebar, Read-Only Detail Modal, and Admin Holiday Settings Modal

import {
    fetchHolidayMeta,
    fetchHolidaySettings,
    saveHolidaySettings,
    fetchHolidays,
    createCustomHoliday,
    updateHolidayRecord,
    deleteHolidayRecord,
    saveHolidayOverride
} from './api.js';
import {
    calendarState,
    isAdmin,
    getLocalTimezone,
    saveHolidayVisibilityPrefs,
    showToast
} from './state.js';

const TYPE_LABELS = {
    public: 'National Public',
    regional: 'Regional',
    company: 'Company Holiday',
    optional: 'Optional / Observance'
};

const SOURCE_LABELS = {
    'date-holidays': 'Automatic (date-holidays)',
    custom: 'Company Custom',
    override: 'Admin Override'
};

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

let refreshCallback = () => {};

export async function initHolidaySidebar(onRefreshHolidays) {
    refreshCallback = onRefreshHolidays || (() => {});

    const toggleBtn = document.getElementById('holidaySidebarToggle');
    const body = document.getElementById('holidaySidebarBody');
    const chevron = document.getElementById('holidaySidebarChevron');

    toggleBtn?.addEventListener('click', () => {
        const isHidden = body.classList.toggle('hidden');
        toggleBtn.setAttribute('aria-expanded', String(!isHidden));
        if (chevron) chevron.classList.toggle('-rotate-90', isHidden);
    });

    const prefs = calendarState.holidayVisibility;
    const bindToggle = (id, key) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.checked = Boolean(prefs[key]);
        el.addEventListener('change', () => {
            calendarState.holidayVisibility[key] = el.checked;
            saveHolidayVisibilityPrefs(calendarState.holidayVisibility);
            refreshCallback();
        });
    };

    bindToggle('holTogglePublic', 'public');
    bindToggle('holToggleRegional', 'regional');
    bindToggle('holToggleCompany', 'company');
    bindToggle('holToggleOptional', 'optional');

    await refreshHolidayRegionLabel();
}

export async function refreshHolidayRegionLabel() {
    const labelEl = document.getElementById('holidayRegionLabel');
    try {
        const data = await fetchHolidaySettings();
        calendarState.holidayConfig = data;
        if (labelEl) {
            const parts = [data.countryName || data.settings?.countryCode, data.regionName || data.settings?.regionCode].filter(Boolean);
            labelEl.textContent = parts.length ? parts.join(' · ') : 'Not configured';
        }
    } catch {
        if (labelEl) labelEl.textContent = 'Unavailable';
    }
}

export function openHolidayDetailModal(hol) {
    const modal = document.getElementById('holidayDetailModal');
    if (!modal) return;

    document.getElementById('hdTitle').textContent = hol.title || 'Holiday';
    document.getElementById('hdDate').textContent = hol.date || '—';
    document.getElementById('hdType').textContent = TYPE_LABELS[hol.holidayType] || 'Holiday';
    document.getElementById('hdCountry').textContent = hol.countryName || hol.countryCode || 'Organization';
    document.getElementById('hdRegion').textContent = hol.regionName || hol.regionCode || 'All regions';
    document.getElementById('hdSource').textContent = SOURCE_LABELS[hol.holidaySource] || 'Organization';
    document.getElementById('hdNonWorking').textContent = hol.isNonWorkingDay ? 'Non-working day' : 'Working / Optional';

    const descEl = document.getElementById('hdDesc');
    if (hol.description) {
        descEl.textContent = hol.description;
        descEl.classList.remove('hidden');
    } else {
        descEl.classList.add('hidden');
    }

    const adminActions = document.getElementById('hdAdminActions');
    adminActions.classList.toggle('hidden', !isAdmin());

    const close = () => {
        if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
        else modal.classList.add('hidden');
    };

    document.getElementById('closeHolidayDetailBtn').onclick = close;
    document.getElementById('hdManageBtn').onclick = () => {
        close();
        openHolidaySettingsModal();
    };

    if (typeof window.showAppDialog === 'function') window.showAppDialog(modal, '#closeHolidayDetailBtn');
    else modal.classList.remove('hidden');
}

export function initHolidaySettingsModal(onRefreshHolidays) {
    refreshCallback = onRefreshHolidays || refreshCallback;

    const openBtn = document.getElementById('openHolidaySettingsBtn');
    const closeBtn = document.getElementById('closeHolidaySettingsBtn');
    const modal = document.getElementById('holidaySettingsModal');
    const countrySel = document.getElementById('hsCountrySelect');
    const regionSel = document.getElementById('hsRegionSelect');
    const yearSel = document.getElementById('hsYearSelect');
    const settingsForm = document.getElementById('holidaySettingsForm');
    const customForm = document.getElementById('hsCustomHolidayForm');

    if (!modal) return;

    const closeModal = () => {
        if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
        else modal.classList.add('hidden');
    };

    openBtn?.addEventListener('click', () => openHolidaySettingsModal());
    closeBtn?.addEventListener('click', closeModal);

    // Populate year selector
    if (yearSel && !yearSel.options.length) {
        const curY = new Date().getFullYear();
        for (let y = curY - 2; y <= curY + 4; y++) {
            const opt = document.createElement('option');
            opt.value = String(y);
            opt.textContent = String(y);
            if (y === curY) opt.selected = true;
            yearSel.appendChild(opt);
        }
        yearSel.addEventListener('change', () => loadSettingsHolidaysList(Number(yearSel.value)));
    }

    countrySel?.addEventListener('change', async () => {
        await loadRegionsSelect(countrySel.value, '');
    });

    settingsForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const workingDays = [];
        document.querySelectorAll('#hsWorkingDays input[type="checkbox"]').forEach((cb) => {
            if (cb.checked) workingDays.push(Number(cb.value));
        });

        try {
            await saveHolidaySettings({
                countryCode: countrySel.value,
                regionCode: regionSel.value,
                timezone: document.getElementById('hsTimezone').value.trim() || getLocalTimezone(),
                workingDays,
                includePublicHolidays: document.getElementById('hsIncludePublic').checked,
                includeRegionalHolidays: document.getElementById('hsIncludeRegional').checked,
                includeOptionalHolidays: document.getElementById('hsIncludeOptional').checked,
                optionalHolidaysAreWorking: document.getElementById('hsOptionalAreWorking').checked
            });
            showToast('Holiday configuration saved.');
            await refreshHolidayRegionLabel();
            await loadSettingsHolidaysList(Number(yearSel.value));
            refreshCallback();
        } catch (err) {
            alert(err.message);
        }
    });

    customForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const title = document.getElementById('hsCustomTitle').value.trim();
        const date = document.getElementById('hsCustomDate').value;
        const holidayType = document.getElementById('hsCustomType').value;
        const isNonWorkingDay = document.getElementById('hsCustomNonWorking').checked;
        if (!title || !date) return;

        try {
            await createCustomHoliday({ title, date, holidayType, isNonWorkingDay });
            document.getElementById('hsCustomTitle').value = '';
            document.getElementById('hsCustomDate').value = '';
            showToast('Holiday added.');
            await loadSettingsHolidaysList(Number(yearSel.value));
            refreshCallback();
        } catch (err) {
            alert(err.message);
        }
    });
}

async function loadRegionsSelect(countryCode, selectedRegion) {
    const regionSel = document.getElementById('hsRegionSelect');
    if (!regionSel) return;
    regionSel.replaceChildren();
    const def = document.createElement('option');
    def.value = '';
    def.textContent = countryCode ? 'All regions / National only' : 'Select country first';
    regionSel.appendChild(def);

    if (!countryCode) return;
    try {
        const meta = await fetchHolidayMeta(countryCode);
        for (const r of (meta.regions || [])) {
            const opt = document.createElement('option');
            opt.value = r.code;
            opt.textContent = `${r.name} (${r.code})`;
            if (r.code === selectedRegion) opt.selected = true;
            regionSel.appendChild(opt);
        }
    } catch { /* ignore */ }
}

export async function openHolidaySettingsModal() {
    const modal = document.getElementById('holidaySettingsModal');
    if (!modal || !isAdmin()) return;

    if (typeof window.showAppDialog === 'function') window.showAppDialog(modal, '#closeHolidaySettingsBtn');
    else modal.classList.remove('hidden');

    try {
        const [configData, metaData] = await Promise.all([
            fetchHolidaySettings(),
            fetchHolidayMeta('')
        ]);
        calendarState.holidayConfig = configData;
        const s = configData.settings || {};

        const countrySel = document.getElementById('hsCountrySelect');
        countrySel.replaceChildren();
        const noneOpt = document.createElement('option');
        noneOpt.value = '';
        noneOpt.textContent = 'None (Custom holidays only)';
        countrySel.appendChild(noneOpt);
        for (const c of (metaData.countries || [])) {
            const opt = document.createElement('option');
            opt.value = c.code;
            opt.textContent = `${c.name} (${c.code})`;
            if (c.code === s.countryCode) opt.selected = true;
            countrySel.appendChild(opt);
        }

        await loadRegionsSelect(s.countryCode, s.regionCode);

        document.getElementById('hsTimezone').value = s.timezone || getLocalTimezone();
        document.getElementById('hsIncludePublic').checked = Boolean(s.includePublicHolidays);
        document.getElementById('hsIncludeRegional').checked = Boolean(s.includeRegionalHolidays);
        document.getElementById('hsIncludeOptional').checked = Boolean(s.includeOptionalHolidays);
        document.getElementById('hsOptionalAreWorking').checked = Boolean(s.optionalHolidaysAreWorking);

        const wdWrap = document.getElementById('hsWorkingDays');
        wdWrap.replaceChildren();
        const activeDays = new Set(s.workingDays || [1, 2, 3, 4, 5]);
        DAYS_SHORT.forEach((lbl, idx) => {
            const label = document.createElement('label');
            label.className = 'inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] cursor-pointer';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.value = String(idx);
            cb.checked = activeDays.has(idx);
            cb.className = 'rounded border-slate-300 text-primary';
            const span = document.createElement('span');
            span.textContent = lbl;
            label.append(cb, span);
            wdWrap.appendChild(label);
        });

        const year = Number(document.getElementById('hsYearSelect')?.value || new Date().getFullYear());
        await loadSettingsHolidaysList(year);
    } catch (err) {
        alert(err.message);
    }
}

async function loadSettingsHolidaysList(year) {
    const listEl = document.getElementById('hsHolidaysList');
    if (!listEl) return;
    listEl.innerHTML = '<p class="text-xs text-slate-400 p-3">Loading holidays…</p>';

    try {
        const start = `${year}-01-01T00:00:00.000Z`;
        const end = `${year}-12-31T23:59:59.999Z`;
        const data = await fetchHolidays({ start, end, includeDisabled: 'true' });
        const holidays = data.holidays || [];

        listEl.replaceChildren();
        if (!holidays.length) {
            listEl.innerHTML = '<p class="text-xs text-slate-400 p-3 text-center">No holidays configured for this year. Select a country or add a custom holiday above.</p>';
            return;
        }

        for (const hol of holidays) {
            const row = document.createElement('div');
            row.className = `flex flex-wrap items-center justify-between gap-2 px-3 py-2 ${hol.isExcluded ? 'bg-slate-50 opacity-60' : ''}`;

            const left = document.createElement('div');
            left.className = 'min-w-0 flex-1';
            const titleEl = document.createElement('div');
            titleEl.className = `font-medium text-ink truncate ${hol.isExcluded ? 'line-through' : ''}`;
            titleEl.textContent = hol.title;

            const metaEl = document.createElement('div');
            metaEl.className = 'text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5';
            metaEl.textContent = `${hol.date} · ${TYPE_LABELS[hol.holidayType] || hol.holidayType} · ${hol.isNonWorkingDay ? 'Non-working' : 'Working'}`;
            if (hol.isOverridden) metaEl.textContent += ' · Overridden';
            if (hol.isExcluded) metaEl.textContent += ' · Excluded';
            left.append(titleEl, metaEl);

            const actions = document.createElement('div');
            actions.className = 'flex items-center gap-1.5 shrink-0';

            // Date edit input
            const dateInput = document.createElement('input');
            dateInput.type = 'date';
            dateInput.value = hol.date;
            dateInput.className = 'form-input text-[11px] py-0.5 px-1.5 w-30';
            dateInput.title = 'Override holiday date';
            dateInput.addEventListener('change', async () => {
                if (!dateInput.value) return;
                try {
                    if (hol.holidaySource === 'custom' && hol._id) {
                        await updateHolidayRecord(hol._id, { date: dateInput.value });
                    } else {
                        await saveHolidayOverride({
                            holidayKey: hol.holidayKey,
                            title: hol.title,
                            date: dateInput.value,
                            originalDate: hol.originalDate || hol.date,
                            holidayType: hol.holidayType,
                            isNonWorkingDay: hol.isNonWorkingDay,
                            isExcluded: hol.isExcluded
                        });
                    }
                    showToast('Holiday date updated.');
                    await loadSettingsHolidaysList(year);
                    refreshCallback();
                } catch (err) {
                    alert(err.message);
                }
            });

            // Non-working toggle button
            const nwBtn = document.createElement('button');
            nwBtn.type = 'button';
            nwBtn.className = `px-2 py-0.5 rounded text-[11px] border ${hol.isNonWorkingDay ? 'border-emerald-200 bg-emerald-50 text-emerald-700' : 'border-slate-200 bg-white text-slate-600'}`;
            nwBtn.textContent = hol.isNonWorkingDay ? 'Non-working' : 'Working';
            nwBtn.addEventListener('click', async () => {
                try {
                    const nextNw = !hol.isNonWorkingDay;
                    if (hol.holidaySource === 'custom' && hol._id) {
                        await updateHolidayRecord(hol._id, { isNonWorkingDay: nextNw });
                    } else {
                        await saveHolidayOverride({
                            holidayKey: hol.holidayKey,
                            title: hol.title,
                            date: hol.date,
                            originalDate: hol.originalDate || hol.date,
                            holidayType: hol.holidayType,
                            isNonWorkingDay: nextNw,
                            isExcluded: hol.isExcluded
                        });
                    }
                    await loadSettingsHolidaysList(year);
                    refreshCallback();
                } catch (err) {
                    alert(err.message);
                }
            });

            actions.append(dateInput, nwBtn);

            if (hol.holidaySource === 'custom' && hol._id) {
                const delBtn = document.createElement('button');
                delBtn.type = 'button';
                delBtn.className = 'px-2 py-0.5 rounded text-[11px] border border-red-200 text-red-600 hover:bg-red-50';
                delBtn.textContent = 'Delete';
                delBtn.addEventListener('click', async () => {
                    if (!confirm(`Delete custom holiday "${hol.title}"?`)) return;
                    try { await deleteHolidayRecord(hol._id); } catch (err) { return alert(err.message); }
                    showToast('Holiday deleted.');
                    await loadSettingsHolidaysList(year);
                    refreshCallback();
                });
                actions.appendChild(delBtn);
            } else {
                const exclBtn = document.createElement('button');
                exclBtn.type = 'button';
                exclBtn.className = 'px-2 py-0.5 rounded text-[11px] border border-slate-200 text-slate-600 hover:bg-slate-50';
                exclBtn.textContent = hol.isExcluded ? 'Restore' : 'Exclude';
                exclBtn.addEventListener('click', async () => {
                    try { await saveHolidayOverride({
                        holidayKey: hol.holidayKey,
                        title: hol.title,
                        date: hol.date,
                        originalDate: hol.originalDate || hol.date,
                        holidayType: hol.holidayType,
                        isNonWorkingDay: hol.isNonWorkingDay,
                        isExcluded: !hol.isExcluded
                    }); } catch (err) { return alert(err.message); }
                    await loadSettingsHolidaysList(year);
                    refreshCallback();
                });
                actions.appendChild(exclBtn);
            }

            row.append(left, actions);
            listEl.appendChild(row);
        }
    } catch (err) {
        listEl.textContent = err.message;
    }
}
