// Nexus Calendar Main Entrypoint (ES6 Module)

import {
    apiRequest,
    fetchCalendarEvents,
    fetchHolidays,
    updateCalendarEvent,
    updateTaskDeadline,
    fetchDueReminders,
    dismissReminder
} from './api.js';
import {
    calendarState,
    CATEGORY_STYLES,
    isAdmin,
    getLocalTimezone,
    formatReadableDateTime,
    renderEmptyIllustration,
    showToast
} from './state.js';
import { initEventDrawer, openCreateEventDrawer, openEventDetailDrawer } from './drawer.js';
import { setupWorkingHoursModal } from './smartSchedule.js';
import { initHolidaySidebar, initHolidaySettingsModal, openHolidayDetailModal } from './holidays.js';

document.addEventListener('DOMContentLoaded', async () => {
    const user = calendarState.currentUser;
    document.getElementById('userName').textContent = user.name || user.email || 'User';
    const roleBadge = document.getElementById('userRoleBadge');
    roleBadge.textContent = user.role || 'Member';
    roleBadge.className = user.role === 'Admin' ? 'badge badge-purple' : 'badge badge-emerald';

    document.getElementById('logoutBtn')?.addEventListener('click', () => {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = '/signin.html';
    });

    try {
        applyRolePermissionsUI();
        await loadReferenceOptions();
        initEventDrawer(() => calendarState.calendar?.refetchEvents());
        setupWorkingHoursModal();
        await initHolidaySidebar(() => calendarState.calendar?.refetchEvents());
        initHolidaySettingsModal(() => calendarState.calendar?.refetchEvents());
        initToolbarAndFilters();
        initMiniCalendar();
        initFullCalendar();
        loadDueRemindersBanner();
    } catch (err) {
        console.error('Calendar init error:', err);
    } finally {
        if (typeof window.hideLoader === 'function') window.hideLoader();
        if (window.lucide) window.lucide.createIcons();
    }
});

async function loadReferenceOptions() {
    const [wsRes, deptRes, usersRes] = await Promise.allSettled([
        apiRequest('/api/workspaces'),
        apiRequest('/api/departments'),
        apiRequest('/api/auth/users')
    ]);

    if (wsRes.status === 'fulfilled') calendarState.workspaces = wsRes.value.workspaces || [];
    if (deptRes.status === 'fulfilled') calendarState.departments = deptRes.value.departments || [];
    if (usersRes.status === 'fulfilled') calendarState.users = usersRes.value.users || [];

    const populate = (id, items, defaultLabel, defaultVal, labelKey = 'name') => {
        const el = document.getElementById(id);
        if (!el) return;
        el.replaceChildren();
        const def = document.createElement('option');
        def.value = defaultVal;
        def.textContent = defaultLabel;
        el.appendChild(def);
        for (const item of items) {
            const opt = document.createElement('option');
            opt.value = item._id;
            opt.textContent = item[labelKey];
            el.appendChild(opt);
        }
    };

    populate('filterWorkspace', calendarState.workspaces, 'All Workspaces', 'ALL');
    populate('evWorkspace', calendarState.workspaces, 'Select Workspace', '');
    populate('filterDepartment', calendarState.departments, 'All Departments', 'ALL');
    populate('evDepartment', calendarState.departments, 'Select Department', '');

    renderScopeSublists();
}

function getAccessibleDepartments() {
    if (isAdmin()) return calendarState.departments;
    const rawDept = calendarState.currentUser?.department;
    const userDeptId = typeof rawDept === 'object' ? rawDept?._id : rawDept;
    if (!userDeptId) return [];
    return calendarState.departments.filter((d) => String(d._id) === String(userDeptId));
}

function syncScopeNavUI() {
    const activeScope = calendarState.filters.scope;
    const activeWs = calendarState.filters.workspaceId;
    const activeDept = calendarState.filters.departmentId;

    document.querySelectorAll('[data-scope]').forEach((b) => {
        const isExpandable = b.id === 'wsScopeToggle' || b.id === 'deptScopeToggle';
        const isActive = b.dataset.scope === activeScope;
        const layout = isExpandable ? 'justify-between' : '';
        b.className = isActive
            ? `w-full flex items-center ${layout} gap-2 px-2 py-1.5 rounded-md text-[13px] font-medium bg-indigo-50 text-primary`
            : `w-full flex items-center ${layout} gap-2 px-2 py-1.5 rounded-md text-[13px] text-slate-600 hover:bg-slate-200/50`;
    });

    document.querySelectorAll('[data-scope-ws]').forEach((btn) => {
        const isActive = activeScope === 'workspace' && String(btn.dataset.scopeWs) === String(activeWs);
        btn.className = isActive
            ? 'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] font-medium bg-indigo-50/80 text-primary text-left'
            : 'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-slate-600 hover:bg-slate-200/50 text-left';
    });

    document.querySelectorAll('[data-scope-dept]').forEach((btn) => {
        const isActive = activeScope === 'department' && String(btn.dataset.scopeDept) === String(activeDept);
        btn.className = isActive
            ? 'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] font-medium bg-indigo-50/80 text-primary text-left'
            : 'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-slate-600 hover:bg-slate-200/50 text-left';
    });
}

function renderScopeSublists() {
    const wsSub = document.getElementById('wsScopeSublist');
    if (wsSub) {
        wsSub.replaceChildren();
        if (!calendarState.workspaces.length) {
            const empty = document.createElement('p');
            empty.className = 'text-[11.5px] text-slate-400 px-2 py-1';
            empty.textContent = 'No workspaces available';
            wsSub.appendChild(empty);
        } else {
            for (const ws of calendarState.workspaces) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.dataset.scopeWs = ws._id;
                btn.className = 'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-slate-600 hover:bg-slate-200/50 text-left';
                const dot = document.createElement('span');
                dot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0';
                const lbl = document.createElement('span');
                lbl.className = 'truncate';
                lbl.textContent = ws.name;
                btn.append(dot, lbl);
                btn.addEventListener('click', () => {
                    calendarState.filters.scope = 'workspace';
                    calendarState.filters.workspaceId = ws._id;
                    calendarState.filters.departmentId = 'ALL';
                    const fWs = document.getElementById('filterWorkspace');
                    const fDept = document.getElementById('filterDepartment');
                    if (fWs) fWs.value = ws._id;
                    if (fDept) fDept.value = 'ALL';
                    syncScopeNavUI();
                    updateFilterChipsUI();
                    calendarState.calendar?.refetchEvents();
                });
                wsSub.appendChild(btn);
            }
        }
    }

    const deptSub = document.getElementById('deptScopeSublist');
    if (deptSub) {
        deptSub.replaceChildren();
        const depts = getAccessibleDepartments();
        if (!depts.length) {
            const empty = document.createElement('p');
            empty.className = 'text-[11.5px] text-slate-400 px-2 py-1';
            empty.textContent = 'No departments available';
            deptSub.appendChild(empty);
        } else {
            for (const dept of depts) {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.dataset.scopeDept = dept._id;
                btn.className = 'w-full flex items-center gap-1.5 px-2 py-1 rounded-md text-[12px] text-slate-600 hover:bg-slate-200/50 text-left';
                const dot = document.createElement('span');
                dot.className = 'w-1.5 h-1.5 rounded-full bg-slate-400 shrink-0';
                const lbl = document.createElement('span');
                lbl.className = 'truncate';
                lbl.textContent = dept.name;
                btn.append(dot, lbl);
                btn.addEventListener('click', () => {
                    calendarState.filters.scope = 'department';
                    calendarState.filters.departmentId = dept._id;
                    calendarState.filters.workspaceId = 'ALL';
                    const fWs = document.getElementById('filterWorkspace');
                    const fDept = document.getElementById('filterDepartment');
                    if (fDept) fDept.value = dept._id;
                    if (fWs) fWs.value = 'ALL';
                    syncScopeNavUI();
                    updateFilterChipsUI();
                    calendarState.calendar?.refetchEvents();
                });
                deptSub.appendChild(btn);
            }
        }
    }
    syncScopeNavUI();
}

function applyRolePermissionsUI() {
    const admin = isAdmin();
    const newBtn = document.getElementById('newEventBtn');
    const findBtn = document.getElementById('findTimeHeaderBtn');
    const holSettingsBtn = document.getElementById('openHolidaySettingsBtn');
    if (admin) {
        newBtn?.classList.remove('hidden');
        findBtn?.classList.remove('hidden');
        holSettingsBtn?.classList.remove('hidden');
    } else {
        newBtn?.remove();
        findBtn?.remove();
        holSettingsBtn?.remove();
    }
}

function initFullCalendar() {
    const calEl = document.getElementById('nexusFullCalendar');
    if (!calEl || !window.FullCalendar) return;

    const admin = isAdmin();
    const isMobile = window.matchMedia('(max-width: 768px)').matches;
    const isDesktop = window.matchMedia('(min-width: 901px)').matches;
    const cal = new window.FullCalendar.Calendar(calEl, {
        initialView: isMobile ? 'listWeek' : 'dayGridMonth',
        headerToolbar: false,
        dayHeaderFormat: { weekday: 'short' },
        height: isDesktop ? '100%' : 'auto',
        expandRows: true,
        fixedWeekCount: false,
        nowIndicator: true,
        displayEventTime: true,
        eventTimeFormat: { hour: 'numeric', minute: '2-digit', meridiem: 'short' },
        selectable: admin,
        editable: admin,
        eventStartEditable: admin,
        eventDurationEditable: admin,
        dayMaxEvents: 3,
        eventDidMount: (info) => {
            const accent = info.event.borderColor || '#3b2fd9';
            info.el.style.setProperty('--nx-ev-accent', accent);
        },
        eventSources: [
            {
                id: 'nexus-events',
                events: async (info, successCb, failureCb) => {
                    try {
                        const f = calendarState.filters;
                        const data = await fetchCalendarEvents({
                            start: info.startStr,
                            end: info.endStr,
                            scope: f.scope,
                            workspaceId: f.workspaceId,
                            departmentId: f.departmentId,
                            category: f.category,
                            ownership: f.ownership,
                            rsvp: f.rsvp,
                            includeTasks: String(f.includeTasks),
                            search: f.search
                        });

                        const rawList = data.events || [];
                        calendarState.activeEvents = rawList;
                        renderUpcomingSidebar(rawList);

                        const mapped = rawList.map((ev) => {
                            const style = CATEGORY_STYLES[ev.category] || CATEGORY_STYLES['Meeting'];
                            return {
                                id: ev.occurrenceId,
                                title: ev.sourceType === 'task' ? `✓ ${ev.title}` : ev.title,
                                start: ev.allDay && ev.allDayStartDate ? ev.allDayStartDate : ev.startTime,
                                end: ev.allDay && ev.allDayEndDate ? ev.allDayEndDate : ev.endTime,
                                allDay: Boolean(ev.allDay),
                                backgroundColor: style.bg,
                                borderColor: style.border,
                                textColor: style.text,
                                editable: Boolean(admin && ev.canEdit && !ev.isRecurringInstance),
                                extendedProps: ev
                            };
                        });
                        successCb(mapped);
                    } catch (err) {
                        failureCb(err);
                    }
                }
            },
            {
                id: 'nexus-holidays',
                events: async (info, successCb) => {
                    try {
                        const vis = calendarState.holidayVisibility || {};
                        if (!vis.public && !vis.regional && !vis.company && !vis.optional) {
                            successCb([]);
                            return;
                        }
                        const f = calendarState.filters;
                        if (f.category !== 'ALL' && f.category !== 'Holiday') {
                            successCb([]);
                            return;
                        }

                        const data = await fetchHolidays({ start: info.startStr, end: info.endStr });
                        const q = (f.search || '').trim().toLowerCase();
                        const holList = (data.holidays || []).filter((h) => {
                            if (!vis[h.holidayType]) return false;
                            if (q && !(h.title || '').toLowerCase().includes(q)) return false;
                            return true;
                        });

                        const mapped = holList.map((h) => ({
                            id: h.occurrenceId,
                            title: h.title,
                            start: h.allDayStartDate,
                            end: h.allDayEndDate,
                            allDay: true,
                            backgroundColor: h.isNonWorkingDay ? '#ecfdf5' : '#f0fdf4',
                            borderColor: h.isNonWorkingDay ? '#059669' : '#34d399',
                            textColor: '#065f46',
                            editable: false,
                            startEditable: false,
                            durationEditable: false,
                            classNames: ['nx-cal-holiday-ev'],
                            extendedProps: h
                        }));
                        successCb(mapped);
                    } catch {
                        successCb([]);
                    }
                }
            }
        ],
        datesSet: (info) => {
            document.getElementById('calRangeTitle').textContent = info.view.title;
            const d = info.view.currentStart;
            if (d) {
                calendarState.selectedDate = d;
                calendarState.miniCalDate = new Date(d.getFullYear(), d.getMonth(), 1);
                renderMiniCalendar();
            }
        },
        select: (info) => {
            if (!isAdmin()) return;
            openCreateEventDrawer({ start: info.start, end: info.end, allDay: info.allDay });
        },
        eventClick: (info) => {
            const raw = info.event.extendedProps;
            if (raw?.sourceType === 'holiday') {
                openHolidayDetailModal(raw);
                return;
            }
            openEventDetailDrawer(raw);
        },
        eventDrop: async (info) => {
            const raw = info.event.extendedProps;
            try {
                if (raw.sourceType === 'task') {
                    await updateTaskDeadline(raw._id, info.event.start.toISOString());
                    showToast('Task deadline rescheduled.');
                } else {
                    const end = info.event.end || new Date(info.event.start.getTime() + 3600000);
                    await updateCalendarEvent(raw._id, {
                        startTime: info.event.start.toISOString(),
                        endTime: end.toISOString(),
                        confirmConflict: true
                    });
                    showToast('Event rescheduled.');
                }
                cal.refetchEvents();
            } catch (err) {
                info.revert();
                alert(err.message);
            }
        },
        eventResize: async (info) => {
            const raw = info.event.extendedProps;
            if (raw.sourceType === 'task') {
                info.revert();
                return;
            }
            try {
                await updateCalendarEvent(raw._id, {
                    startTime: info.event.start.toISOString(),
                    endTime: info.event.end.toISOString(),
                    confirmConflict: true
                });
                showToast('Event duration updated.');
            } catch (err) {
                info.revert();
                alert(err.message);
            }
        }
    });

    cal.render();
    calendarState.calendar = cal;

    // Auto-resize FullCalendar when either sidebar collapses or viewport changes
    const calMain = document.querySelector('.nx-cal-main');
    if (calMain && typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => {
            cal.updateSize();
        });
        ro.observe(calMain);
    }
}

function setCalendarView(viewName) {
    calendarState.calendar?.changeView(viewName);
    document.querySelectorAll('[data-cal-view]').forEach((b) => {
        const active = b.dataset.calView === viewName;
        b.className = active
            ? 'px-2.5 h-full rounded-md bg-white text-ink shadow-2xs font-medium'
            : 'px-2.5 h-full rounded-md text-slate-600 hover:text-ink';
    });
    const mobSel = document.getElementById('calViewSelect');
    if (mobSel) mobSel.value = viewName;
}

function updateFilterChipsUI() {
    const f = calendarState.filters;
    const chips = [];

    if (f.search) chips.push({ label: `Search: "${f.search}"`, clear: () => { f.search = ''; document.getElementById('calSearchInput').value = ''; } });
    if (f.category !== 'ALL') chips.push({ label: `Category: ${f.category}`, clear: () => { f.category = 'ALL'; document.getElementById('filterCategory').value = 'ALL'; } });
    if (f.workspaceId !== 'ALL') {
        const sel = document.getElementById('filterWorkspace');
        chips.push({ label: `Workspace: ${sel?.options[sel.selectedIndex]?.textContent || ''}`, clear: () => { f.workspaceId = 'ALL'; if (sel) sel.value = 'ALL'; } });
    }
    if (f.departmentId !== 'ALL') {
        const sel = document.getElementById('filterDepartment');
        chips.push({ label: `Dept: ${sel?.options[sel.selectedIndex]?.textContent || ''}`, clear: () => { f.departmentId = 'ALL'; if (sel) sel.value = 'ALL'; } });
    }
    if (f.ownership !== 'all') chips.push({ label: `Owner: ${f.ownership}`, clear: () => { f.ownership = 'all'; document.getElementById('filterOwnership').value = 'all'; } });
    if (f.rsvp !== 'all') chips.push({ label: `RSVP: ${f.rsvp}`, clear: () => { f.rsvp = 'all'; document.getElementById('filterRsvp').value = 'all'; } });
    if (!f.includeTasks) chips.push({ label: 'Task deadlines hidden', clear: () => { f.includeTasks = true; document.getElementById('filterIncludeTasks').checked = true; } });

    const popoverCount = chips.filter((c) => !c.label.startsWith('Search:')).length;
    const badge = document.getElementById('calFilterCount');
    if (badge) {
        badge.textContent = String(popoverCount);
        badge.classList.toggle('hidden', popoverCount === 0);
    }

    const bar = document.getElementById('calActiveFilterBar');
    const wrap = document.getElementById('calActiveFilterChips');
    if (!bar || !wrap) return;
    wrap.replaceChildren();
    bar.classList.toggle('hidden', chips.length === 0);

    for (const c of chips) {
        const chip = document.createElement('span');
        chip.className = 'inline-flex items-center gap-1 rounded-full border border-slate-200 bg-white px-2.5 py-0.5 text-[11px] text-slate-700';
        const lbl = document.createElement('span');
        lbl.textContent = c.label;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.className = 'text-slate-400 hover:text-ink font-bold ml-0.5';
        rm.textContent = '×';
        rm.onclick = () => {
            c.clear();
            syncScopeNavUI();
            updateFilterChipsUI();
            calendarState.calendar?.refetchEvents();
        };
        chip.append(lbl, rm);
        wrap.appendChild(chip);
    }
}

function initToolbarAndFilters() {
    document.getElementById('newEventBtn')?.addEventListener('click', () => openCreateEventDrawer());
    document.getElementById('findTimeHeaderBtn')?.addEventListener('click', () => {
        openCreateEventDrawer();
        setTimeout(() => document.getElementById('findTimeBtn')?.click(), 60);
    });
    document.getElementById('calTodayBtn')?.addEventListener('click', () => calendarState.calendar?.today());
    document.getElementById('calPrevBtn')?.addEventListener('click', () => calendarState.calendar?.prev());
    document.getElementById('calNextBtn')?.addEventListener('click', () => calendarState.calendar?.next());
    document.getElementById('viewAllUpcomingBtn')?.addEventListener('click', () => setCalendarView('listWeek'));

    document.querySelectorAll('[data-cal-view]').forEach((btn) => {
        btn.addEventListener('click', () => setCalendarView(btn.dataset.calView));
    });
    document.getElementById('calViewSelect')?.addEventListener('change', (e) => setCalendarView(e.target.value));

    // Toggle secondary mini-sidebar (desktop collapse / mobile drawer)
    const shell = document.getElementById('calendarShell');
    document.getElementById('toggleCalSidebarBtn')?.addEventListener('click', () => {
        if (window.matchMedia('(max-width: 1024px)').matches) {
            shell.classList.toggle('mobile-aside-open');
        } else {
            shell.classList.toggle('sidebar-collapsed');
        }
        setTimeout(() => calendarState.calendar?.updateSize(), 160);
    });

    // Filter popover toggle & outside click
    const popoverWrap = document.getElementById('calFilterPopoverWrap');
    const popover = document.getElementById('calFilterPopover');
    const filterBtn = document.getElementById('toggleCalFilterPopoverBtn');
    filterBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const hidden = popover.classList.toggle('hidden');
        filterBtn.setAttribute('aria-expanded', String(!hidden));
    });
    document.addEventListener('click', (e) => {
        if (popover && !popover.classList.contains('hidden') && popoverWrap && !popoverWrap.contains(e.target)) {
            popover.classList.add('hidden');
            filterBtn?.setAttribute('aria-expanded', 'false');
        }
    });

    document.getElementById('calClearFiltersBtn')?.addEventListener('click', () => {
        calendarState.filters = {
            ...calendarState.filters,
            workspaceId: 'ALL',
            departmentId: 'ALL',
            category: 'ALL',
            ownership: 'all',
            rsvp: 'all',
            includeTasks: true,
            search: ''
        };
        document.getElementById('calSearchInput').value = '';
        document.getElementById('filterCategory').value = 'ALL';
        document.getElementById('filterWorkspace').value = 'ALL';
        document.getElementById('filterDepartment').value = 'ALL';
        document.getElementById('filterOwnership').value = 'all';
        document.getElementById('filterRsvp').value = 'all';
        document.getElementById('filterIncludeTasks').checked = true;
        updateFilterChipsUI();
        calendarState.calendar?.refetchEvents();
    });

    // Scope buttons (with expandable Workspaces and Departments selectors)
    const toggleSublist = (btn, sublistId, chevronId, forceExpand = null) => {
        const sub = document.getElementById(sublistId);
        const chev = document.getElementById(chevronId);
        if (!sub) return;
        const willExpand = forceExpand !== null ? forceExpand : sub.classList.contains('hidden');
        sub.classList.toggle('hidden', !willExpand);
        btn.setAttribute('aria-expanded', String(willExpand));
        if (chev) chev.classList.toggle('rotate-90', willExpand);
    };

    document.querySelectorAll('[data-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
            const targetScope = btn.dataset.scope;
            const wasActive = calendarState.filters.scope === targetScope;

            if (targetScope === 'workspace') {
                toggleSublist(btn, 'wsScopeSublist', 'wsScopeChevron', wasActive ? null : true);
            } else if (targetScope === 'department') {
                toggleSublist(btn, 'deptScopeSublist', 'deptScopeChevron', wasActive ? null : true);
            }

            calendarState.filters.scope = targetScope;
            calendarState.filters.workspaceId = 'ALL';
            calendarState.filters.departmentId = 'ALL';
            const fWs = document.getElementById('filterWorkspace');
            const fDept = document.getElementById('filterDepartment');
            if (fWs) fWs.value = 'ALL';
            if (fDept) fDept.value = 'ALL';

            syncScopeNavUI();
            updateFilterChipsUI();
            calendarState.calendar?.refetchEvents();
        });
    });

    // Expandable search toggle
    const searchWrap = document.getElementById('calSearchWrap');
    const searchToggle = document.getElementById('calSearchToggleBtn');
    const searchInput = document.getElementById('calSearchInput');
    searchToggle?.addEventListener('mousedown', (e) => {
        e.preventDefault();
    });
    searchToggle?.addEventListener('click', () => {
        const open = searchWrap.classList.toggle('is-open');
        if (open) searchInput?.focus();
    });
    searchInput?.addEventListener('blur', () => {
        if (!searchInput.value.trim()) searchWrap.classList.remove('is-open');
    });
    searchInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !searchInput.value.trim()) {
            searchWrap.classList.remove('is-open');
            searchToggle?.focus();
        }
    });

    // Filters
    const bindSelect = (id, key) => {
        document.getElementById(id)?.addEventListener('change', (e) => {
            calendarState.filters[key] = e.target.value;
            updateFilterChipsUI();
            calendarState.calendar?.refetchEvents();
        });
    };
    bindSelect('filterWorkspace', 'workspaceId');
    bindSelect('filterDepartment', 'departmentId');
    bindSelect('filterCategory', 'category');
    bindSelect('filterOwnership', 'ownership');
    bindSelect('filterRsvp', 'rsvp');

    document.getElementById('filterIncludeTasks')?.addEventListener('change', (e) => {
        calendarState.filters.includeTasks = e.target.checked;
        updateFilterChipsUI();
        calendarState.calendar?.refetchEvents();
    });

    let searchTimer = null;
    document.getElementById('calSearchInput')?.addEventListener('input', (e) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            calendarState.filters.search = e.target.value.trim();
            updateFilterChipsUI();
            calendarState.calendar?.refetchEvents();
        }, 250);
    });
}

function initMiniCalendar() {
    const wrap = document.getElementById('calDatePickerWrap');
    const btn = document.getElementById('calDatePickerBtn');
    const popover = document.getElementById('calDatePickerPopover');
    const monthSel = document.getElementById('dpMonthSelect');
    const yearSel = document.getElementById('dpYearSelect');

    if (monthSel) {
        const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
        months.forEach((m, idx) => {
            const opt = document.createElement('option');
            opt.value = String(idx);
            opt.textContent = m;
            monthSel.appendChild(opt);
        });
        monthSel.addEventListener('change', () => {
            calendarState.miniCalDate.setMonth(Number(monthSel.value));
            renderMiniCalendar();
        });
    }

    if (yearSel) {
        const curYear = new Date().getFullYear();
        for (let y = curYear - 5; y <= curYear + 5; y++) {
            const opt = document.createElement('option');
            opt.value = String(y);
            opt.textContent = String(y);
            yearSel.appendChild(opt);
        }
        yearSel.addEventListener('change', () => {
            calendarState.miniCalDate.setFullYear(Number(yearSel.value));
            renderMiniCalendar();
        });
    }

    btn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const hidden = popover.classList.toggle('hidden');
        btn.setAttribute('aria-expanded', String(!hidden));
        if (!hidden) renderMiniCalendar();
    });

    document.addEventListener('click', (e) => {
        if (popover && !popover.classList.contains('hidden') && wrap && !wrap.contains(e.target)) {
            popover.classList.add('hidden');
            btn?.setAttribute('aria-expanded', 'false');
        }
    });

    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && popover && !popover.classList.contains('hidden')) {
            popover.classList.add('hidden');
            btn?.setAttribute('aria-expanded', 'false');
        }
    });

    document.getElementById('miniPrevBtn')?.addEventListener('click', () => {
        calendarState.miniCalDate.setMonth(calendarState.miniCalDate.getMonth() - 1);
        renderMiniCalendar();
    });
    document.getElementById('miniNextBtn')?.addEventListener('click', () => {
        calendarState.miniCalDate.setMonth(calendarState.miniCalDate.getMonth() + 1);
        renderMiniCalendar();
    });
    renderMiniCalendar();
}

function renderMiniCalendar() {
    const dt = calendarState.miniCalDate;
    const year = dt.getFullYear();
    const month = dt.getMonth();

    const monthSel = document.getElementById('dpMonthSelect');
    const yearSel = document.getElementById('dpYearSelect');
    if (monthSel) monthSel.value = String(month);
    if (yearSel) yearSel.value = String(year);

    const grid = document.getElementById('miniCalGrid');
    if (!grid) return;
    grid.replaceChildren();

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayStr = new Date().toDateString();
    const selectedStr = calendarState.selectedDate ? new Date(calendarState.selectedDate).toDateString() : '';

    for (let i = 0; i < firstDay; i++) {
        const blank = document.createElement('span');
        grid.appendChild(blank);
    }

    for (let d = 1; d <= daysInMonth; d++) {
        const cellDate = new Date(year, month, d);
        const isToday = cellDate.toDateString() === todayStr;
        const isSel = cellDate.toDateString() === selectedStr;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `nx-mini-day${isToday ? ' is-today' : ''}${isSel ? ' is-selected' : ''}`;
        btn.textContent = String(d);
        btn.addEventListener('click', () => {
            calendarState.selectedDate = cellDate;
            calendarState.calendar?.gotoDate(cellDate);
            renderMiniCalendar();
            document.getElementById('calDatePickerPopover')?.classList.add('hidden');
            document.getElementById('calDatePickerBtn')?.setAttribute('aria-expanded', 'false');
        });
        grid.appendChild(btn);
    }
}

function renderUpcomingSidebar(events) {
    const list = document.getElementById('upcomingEventsList');
    if (!list) return;

    const now = new Date();
    const upcoming = events
        .filter((e) => new Date(e.endTime) >= now)
        .slice(0, 5);

    list.replaceChildren();
    if (!upcoming.length) {
        const emptyByScope = {
            workspace: ['No workspace events', 'No upcoming events or deadlines in this workspace.'],
            department: ['No department events', 'No upcoming events for this department.'],
            organization: ['No organization events', 'No upcoming company-wide events or holidays.'],
            personal: ['Your schedule is clear.', 'No upcoming personal events or tasks.'],
            all: ['Your schedule is clear.', 'No upcoming events.']
        };
        const [title, subtitle] = emptyByScope[calendarState.filters.scope] || emptyByScope.all;
        renderEmptyIllustration(
            list,
            calendarState.filters.search ? 'cal-empty-search' : 'cal-empty-upcoming',
            calendarState.filters.search ? 'No matching events' : title,
            calendarState.filters.search ? 'Try a different search query.' : subtitle
        );
        return;
    }

    const tz = getLocalTimezone();
    let lastGroupLabel = '';
    for (const ev of upcoming) {
        const startDt = new Date(ev.startTime);
        const groupLabel = startDt.toDateString() === now.toDateString()
            ? 'Today'
            : startDt.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

        if (groupLabel !== lastGroupLabel) {
            lastGroupLabel = groupLabel;
            const grpHdr = document.createElement('div');
            grpHdr.className = 'text-[10.5px] font-semibold text-slate-400 pt-2 pb-0.5 px-1 border-none';
            grpHdr.textContent = groupLabel;
            list.appendChild(grpHdr);
        }

        const style = CATEGORY_STYLES[ev.category] || CATEGORY_STYLES['Meeting'];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'w-full text-left px-1.5 py-2 hover:bg-slate-200/40 transition flex items-start gap-2';
        btn.addEventListener('click', () => openEventDetailDrawer(ev));

        const bar = document.createElement('span');
        bar.className = 'w-1 h-7 rounded-full mt-0.5 shrink-0';
        bar.style.backgroundColor = style.border;

        const info = document.createElement('div');
        info.className = 'min-w-0';
        const t = document.createElement('div');
        t.className = 'text-[12.5px] font-medium text-ink truncate';
        t.textContent = ev.title;
        const tm = document.createElement('div');
        tm.className = 'text-[11px] text-slate-500 truncate';
        tm.textContent = `${ev.allDay ? 'All day' : formatReadableDateTime(ev.startTime, tz).split('·')[1]?.trim() || ''} · ${ev.category}`;
        info.append(t, tm);

        btn.append(bar, info);
        list.appendChild(btn);
    }
}

async function loadDueRemindersBanner() {
    const banner = document.getElementById('dueRemindersBanner');
    if (!banner) return;
    try {
        const data = await fetchDueReminders();
        const reminders = data.reminders || [];
        banner.replaceChildren();
        banner.classList.toggle('hidden', !reminders.length);
        for (const r of reminders.slice(0, 2)) {
            const row = document.createElement('div');
            row.className = 'flex items-center justify-between gap-3 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3.5 py-2 text-xs text-ink';
            const msg = document.createElement('span');
            msg.textContent = `Reminder: "${r.event.title}" starts at ${formatReadableDateTime(r.occurrenceStart)}`;
            const dis = document.createElement('button');
            dis.type = 'button';
            dis.className = 'font-semibold text-primary hover:underline shrink-0';
            dis.textContent = 'Dismiss';
            dis.onclick = async () => {
                await dismissReminder(r._id);
                row.remove();
                if (!banner.children.length) banner.classList.add('hidden');
            };
            row.append(msg, dis);
            banner.appendChild(row);
        }
    } catch {
        // Non-blocking
    }
}
