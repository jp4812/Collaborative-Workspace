// Nexus Calendar Main Entrypoint (ES6 Module)

import {
    apiRequest,
    fetchCalendarEvents,
    updateCalendarEvent,
    updateTaskDeadline,
    fetchDueReminders,
    dismissReminder
} from './api.js';
import {
    calendarState,
    CATEGORY_STYLES,
    getLocalTimezone,
    formatReadableDateTime,
    renderEmptyIllustration,
    showToast
} from './state.js';
import { initEventDrawer, openCreateEventDrawer, openEventDetailDrawer } from './drawer.js';
import { setupWorkingHoursModal } from './smartSchedule.js';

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
        await loadReferenceOptions();
        initEventDrawer(() => calendarState.calendar?.refetchEvents());
        setupWorkingHoursModal();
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
}

function initFullCalendar() {
    const calEl = document.getElementById('nexusFullCalendar');
    if (!calEl || !window.FullCalendar) return;

    const isMobile = window.matchMedia('(max-width: 768px)').matches;
    const isDesktop = window.matchMedia('(min-width: 901px)').matches;
    const cal = new window.FullCalendar.Calendar(calEl, {
        initialView: isMobile ? 'listWeek' : 'dayGridMonth',
        headerToolbar: false,
        height: isDesktop ? '100%' : 'auto',
        expandRows: true,
        fixedWeekCount: false,
        nowIndicator: true,
        selectable: true,
        editable: true,
        dayMaxEvents: 3,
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
                        editable: Boolean(ev.canEdit && !ev.isRecurringInstance),
                        extendedProps: ev
                    };
                });
                successCb(mapped);
            } catch (err) {
                failureCb(err);
            }
        },
        datesSet: (info) => {
            document.getElementById('calRangeTitle').textContent = info.view.title;
        },
        select: (info) => {
            openCreateEventDrawer({ start: info.start, end: info.end, allDay: info.allDay });
        },
        eventClick: (info) => {
            openEventDetailDrawer(info.event.extendedProps);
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
            ? 'px-2.5 h-full rounded-md bg-indigo-50 text-primary font-semibold'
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

    // Scope buttons
    document.querySelectorAll('[data-scope]').forEach((btn) => {
        btn.addEventListener('click', () => {
            calendarState.filters.scope = btn.dataset.scope;
            document.querySelectorAll('[data-scope]').forEach((b) => {
                b.className = b === btn
                    ? 'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs font-medium bg-indigo-50 text-primary'
                    : 'w-full flex items-center gap-2 px-2 py-1.5 rounded-md text-xs text-slate-600 hover:bg-slate-50';
            });
            calendarState.calendar?.refetchEvents();
        });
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
    document.getElementById('miniMonthLabel').textContent = dt.toLocaleString('en-US', { month: 'long', year: 'numeric' });

    const grid = document.getElementById('miniCalGrid');
    grid.replaceChildren();

    const firstDay = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const todayStr = new Date().toDateString();

    for (let i = 0; i < firstDay; i++) {
        const blank = document.createElement('span');
        grid.appendChild(blank);
    }

    for (let d = 1; d <= daysInMonth; d++) {
        const cellDate = new Date(year, month, d);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `nx-mini-day${cellDate.toDateString() === todayStr ? ' is-today' : ''}`;
        btn.textContent = String(d);
        btn.addEventListener('click', () => {
            calendarState.calendar?.gotoDate(cellDate);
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
        renderEmptyIllustration(
            list,
            calendarState.filters.search ? 'cal-empty-search' : 'cal-empty-upcoming',
            calendarState.filters.search ? 'No matching events' : 'No upcoming events',
            calendarState.filters.search ? 'Try a different search query.' : 'Your upcoming schedule is clear.'
        );
        return;
    }

    const tz = getLocalTimezone();
    for (const ev of upcoming) {
        const style = CATEGORY_STYLES[ev.category] || CATEGORY_STYLES['Meeting'];
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'w-full text-left rounded-lg px-2.5 py-2 hover:bg-slate-50 transition flex items-start gap-2';
        btn.addEventListener('click', () => openEventDetailDrawer(ev));

        const dot = document.createElement('span');
        dot.className = 'w-2 h-2 rounded-full mt-1.5 shrink-0';
        dot.style.backgroundColor = style.border;

        const info = document.createElement('div');
        info.className = 'min-w-0';
        const t = document.createElement('div');
        t.className = 'text-xs font-medium text-ink truncate';
        t.textContent = ev.title;
        const tm = document.createElement('div');
        tm.className = 'text-[10.5px] text-slate-400 truncate';
        tm.textContent = `${formatReadableDateTime(ev.startTime, tz)} · ${ev.category}`;
        info.append(t, tm);

        btn.append(dot, info);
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
