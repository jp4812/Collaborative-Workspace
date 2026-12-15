// Right-Side Event Drawer (Create, View, Edit, Duplicate, Cancel, RSVP, Recurrence, Task Detail)

import {
    createCalendarEvent,
    updateCalendarEvent,
    cancelCalendarEvent,
    sendEventRsvp,
} from './api.js';
import {
    calendarState,
    CATEGORY_STYLES,
    getUserId,
    isAdmin,
    getLocalTimezone,
    toLocalInputValue,
    formatReadableDateTime,
    showToast
} from './state.js';

let activeEventRecord = null;
let selectedAttendees = new Set();

export function initEventDrawer(onRefreshCalendar) {
    const backdrop = document.getElementById('eventDrawerBackdrop');
    const closeBtn = document.getElementById('closeEventDrawerBtn');
    const form = document.getElementById('eventForm');
    const toggleMoreBtn = document.getElementById('toggleMoreEventOpts');
    const moreOpts = document.getElementById('eventMoreOptions');
    const attendeeSearch = document.getElementById('evAttendeeSearch');
    const durationSelect = document.getElementById('evDurationSelect');

    closeBtn?.addEventListener('click', closeDrawer);
    backdrop?.addEventListener('click', (e) => {
        if (e.target === backdrop) closeDrawer();
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && !backdrop.classList.contains('hidden')) closeDrawer();
    });

    // Progressive disclosure for optional settings
    toggleMoreBtn?.addEventListener('click', () => {
        const hidden = moreOpts.classList.toggle('hidden');
        toggleMoreBtn.textContent = hidden ? 'More options (location, recurrence, reminders)' : 'Hide optional settings';
    });

    // Sync end time when duration changes
    durationSelect?.addEventListener('change', () => {
        const sVal = document.getElementById('evStart').value;
        if (!sVal) return;
        const mins = Number(durationSelect.value) || 30;
        const end = window.luxon.DateTime.fromISO(sVal, { zone: document.getElementById('evTimezone').value }).plus({ minutes: mins }).toJSDate();
        document.getElementById('evEnd').value = toLocalInputValue(end, document.getElementById('evTimezone').value);
    });

    // Attendee search filter
    attendeeSearch?.addEventListener('input', () => renderAttendeePicker(attendeeSearch.value));

    // Scope visibility helper
    document.getElementById('evScope')?.addEventListener('change', (e) => {
        const val = e.target.value;
        document.getElementById('evWorkspaceWrap').classList.toggle('hidden', val !== 'workspace');
        document.getElementById('evDeptWrap').classList.toggle('hidden', val !== 'department');

        if (val === 'workspace') {
            const wsSel = document.getElementById('evWorkspace');
            if (wsSel && !wsSel.value) {
                if (calendarState.filters?.workspaceId && calendarState.filters.workspaceId !== 'ALL') {
                    wsSel.value = calendarState.filters.workspaceId;
                } else if (calendarState.workspaces?.length === 1) {
                    wsSel.value = calendarState.workspaces[0]._id;
                }
            }
        } else if (val === 'department') {
            const deptSel = document.getElementById('evDepartment');
            if (deptSel && !deptSel.value) {
                if (calendarState.filters?.departmentId && calendarState.filters.departmentId !== 'ALL') {
                    deptSel.value = calendarState.filters.departmentId;
                } else if (calendarState.departments?.length === 1) {
                    deptSel.value = calendarState.departments[0]._id;
                }
            }
        }
    });

    // Recurrence preset toggle
    document.getElementById('evRecurrenceFreq')?.addEventListener('change', (e) => {
        document.getElementById('evRecurrenceEndWrap').classList.toggle('hidden', !e.target.value);
    });

    const refreshPicker = () => renderAttendeePicker(attendeeSearch.value);
    for (const id of ['evWorkspace', 'evDepartment', 'evScope']) {
        document.getElementById(id).addEventListener('change', refreshPicker);
    }
    document.getElementById('evEditMode').addEventListener('change', () => {
        setEditFields(activeEventRecord);
    });
    document.getElementById('evAllDay').addEventListener('change', e => {
        const start = document.getElementById('evStart');
        const end = document.getElementById('evEnd');
        setTimes(start.value, end.value, e.target.checked);
    });

    form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = document.getElementById('evErrorBox');
        errBox.classList.add('hidden');

        const tz = document.getElementById('evTimezone').value || getLocalTimezone();
        const allDay = document.getElementById('evAllDay').checked;
        const startVal = document.getElementById('evStart').value;
        const endVal = document.getElementById('evEnd').value;

        const zone = allDay ? 'UTC' : tz;
        const startTime = window.luxon.DateTime.fromISO(startVal, { zone });
        const endTime = window.luxon.DateTime.fromISO(endVal, { zone });
        const fail = message => {
            errBox.textContent = message;
            errBox.classList.remove('hidden');
            errBox.scrollIntoView({ block: 'center' });
        };
        if (!startTime.isValid || !endTime.isValid) return fail('Check dates and timezone.');
        if (!allDay && (toLocalInputValue(startTime.toJSDate(), zone) !== startVal.slice(0, 16) ||
            toLocalInputValue(endTime.toJSDate(), zone) !== endVal.slice(0, 16))) {
            return fail('This local time does not exist due to daylight saving. Choose a different time.');
        }
        if (endTime <= startTime) return fail('End must be after start.');

        const freq = document.getElementById('evRecurrenceFreq').value;
        const untilVal = document.getElementById('evRecurrenceUntil').value;
        const countVal = document.getElementById('evRecurrenceCount').value;
        if (freq && untilVal && untilVal < startVal.slice(0, 10)) return fail('Recurrence cannot end before the event starts.');
        if (freq && untilVal && countVal) return fail('Set either an end date or a repeat count.');
        let rruleString = null;
        if (freq && window.rrule?.RRule) {
            const opts = { freq: window.rrule.RRule[freq] };
            if (untilVal) opts.until = new Date(untilVal + 'T23:59:59Z');
            else if (countVal) opts.count = Math.max(1, Number(countVal));
            rruleString = new window.rrule.RRule(opts).toString();
        }

        const remVal = document.getElementById('evReminderSelect').value;
        const reminders = remVal !== '' ? [{ minutesBefore: Number(remVal) }] : [];

        const scopeVal = document.getElementById('evScope').value;
        const wsVal = document.getElementById('evWorkspace').value || null;
        const deptVal = document.getElementById('evDepartment').value || null;

        if (scopeVal === 'workspace' && !wsVal) {
            return fail('Select a workspace.');
        }
        if (scopeVal === 'department' && !deptVal) {
            return fail('Select a department.');
        }

        const payload = {
            title: document.getElementById('evTitle').value.trim(),
            description: document.getElementById('evDesc').value.trim(),
            category: document.getElementById('evCategory').value,
            startTime: startTime.toJSDate().toISOString(),
            endTime: endTime.toJSDate().toISOString(),
            timezone: tz,
            allDay,
            allDayStartDate: allDay && startVal ? startVal.slice(0, 10) : null,
            allDayEndDate: allDay && endVal ? endVal.slice(0, 10) : null,
            scope: scopeVal,
            visibility: document.getElementById('evVisibility').value,
            workspaceId: wsVal,
            departmentId: deptVal,
            attendeeIds: Array.from(selectedAttendees),
            location: document.getElementById('evLocation').value.trim(),
            meetingLink: document.getElementById('evMeetingLink').value.trim(),
            rruleString,
            reminders,
        };

        const editId = document.getElementById('evEditId').value;
        const editMode = document.getElementById('evEditMode')?.value || 'series';
        const occurrenceDate = document.getElementById('evOccurrenceDate')?.value || null;

        try {
            form.querySelector('[type=submit]').disabled = true;
            if (editId) {
                await updateCalendarEvent(editId, { ...payload, editMode, occurrenceDate });
                showToast('Event updated.');
            } else {
                await createCalendarEvent(payload);
                showToast('Event created.');
            }
            closeDrawer();
            onRefreshCalendar();
        } catch (err) {
            fail(err.message);
        } finally {
            form.querySelector('[type=submit]').disabled = false;
        }
    });

    // Cancel / Delete / Duplicate buttons inside view mode
    document.getElementById('evDuplicateBtn')?.addEventListener('click', () => {
        if (!activeEventRecord) return;
        const copy = { ...activeEventRecord, series: null, _id: null, title: `${activeEventRecord.title} (Copy)` };
        openCreateEventDrawer({ prefill: copy });
    });

    for (const [button, mode, question] of [
        ['evCancelSeriesBtn', 'series', 'Cancel this event and all repeats?'],
        ['evCancelSingleBtn', 'single', 'Cancel only this occurrence?'],
        ['evDeleteBtn', 'delete', 'Permanently delete this event and all repeats?']
    ]) {
        document.getElementById(button).onclick = async () => {
            if (!isAdmin() || !activeEventRecord?.canEdit || !confirm(question)) return;
            try {
                await cancelCalendarEvent(activeEventRecord._id, mode, activeEventRecord.occurrenceDate);
                closeDrawer();
                onRefreshCalendar();
            } catch (err) {
                alert(err.message);
            }
        };
    }

    document.getElementById('evSwitchToEditBtn')?.addEventListener('click', () => {
        if (!activeEventRecord) return;
        openCreateEventDrawer({ prefill: activeEventRecord, editId: activeEventRecord._id });
    });
}

export function closeDrawer() {
    window.closeAppDialog(document.getElementById('eventDrawerBackdrop'));
}

function setTimes(start, end, allDay) {
    const from = document.getElementById('evStart');
    const to = document.getElementById('evEnd');
    from.type = to.type = allDay ? 'date' : 'datetime-local';
    document.querySelector('label[for=evEnd]').textContent = allDay ? 'End (exclusive)' : 'End';
    document.getElementById('evDurationSelect').hidden = allDay;
    from.value = allDay ? start.slice(0, 10) : start.length === 10 ? start + 'T00:00' : start;
    to.value = allDay ? end.slice(0, 10) : end.length === 10 ? end + 'T00:00' : end;
    if (allDay && from.value && to.value <= from.value) {
        to.value = window.luxon.DateTime.fromISO(from.value).plus({ days: 1 }).toISODate();
    }
}

function setEditFields(record) {
    const single = document.getElementById('evEditMode').value === 'single';
    document.getElementById('evTimezone').value = record.timezone || getLocalTimezone();
    document.getElementById('evAllDay').checked = Boolean(record.allDay);
    const data = single ? record : { ...record, ...record.series };
    const zone = data.allDay ? 'UTC' : data.timezone;
    setTimes(toLocalInputValue(data.startTime, zone), toLocalInputValue(data.endTime, zone), data.allDay);
    for (const [id, key] of Object.entries({ evTitle: 'title', evDesc: 'description', evLocation: 'location', evMeetingLink: 'meetingLink' })) {
        document.getElementById(id).value = data[key] || '';
    }
    for (const id of ['evCategory', 'evScope', 'evWorkspace', 'evDepartment', 'evAllDay', 'evTimezone',
        'evVisibility', 'evRecurrenceFreq', 'evRecurrenceCount', 'evRecurrenceUntil', 'evReminderSelect', 'evAttendeeSearch']) {
        document.getElementById(id).disabled = single;
    }
    document.getElementById('evAttendeeList').inert = single;
    document.getElementById('evSelectedAttendeesChips').inert = single;
}

export function openCreateEventDrawer({ start = null, end = null, allDay = false, prefill = null, editId = null } = {}) {
    if (!isAdmin()) return;
    const backdrop = document.getElementById('eventDrawerBackdrop');
    const viewPanel = document.getElementById('eventViewMode');
    const form = document.getElementById('eventForm');
    const titleEl = document.getElementById('eventDrawerTitle');

    viewPanel.classList.add('hidden');
    form.classList.remove('hidden');
    document.getElementById('evErrorBox').classList.add('hidden');

    form.reset();
    document.getElementById('eventMoreOptions').classList.add('hidden');
    document.getElementById('toggleMoreEventOpts').textContent = 'More options (location, recurrence, reminders)';
    const rule = prefill?.rruleString ? window.rrule.RRule.parseString(prefill.rruleString) : {};
    const freq = document.getElementById('evRecurrenceFreq');
    freq.value = window.rrule.RRule.FREQUENCIES[rule.freq] || '';
    freq.dispatchEvent(new Event('change'));
    document.getElementById('evRecurrenceCount').value = rule.count || '';
    document.getElementById('evRecurrenceUntil').value = rule.until?.toISOString().slice(0, 10) || '';
    if (prefill) document.getElementById('evReminderSelect').value = prefill.reminders?.[0]?.minutesBefore ?? '';
    selectedAttendees = new Set();

    const tz = prefill?.timezone || getLocalTimezone();
    document.getElementById('evTimezone').value = tz;
    document.getElementById('evEditId').value = editId || '';
    document.getElementById('evOccurrenceDate').value = prefill?.occurrenceDate || '';
    document.getElementById('evEditModeWrap').classList.toggle('hidden', !(editId && prefill?.isRecurringInstance));

    titleEl.textContent = editId ? 'Edit Event' : 'New Event';

    const defStart = prefill?.startTime ? new Date(prefill.startTime) : (start || new Date(Math.ceil(Date.now() / 1800000) * 1800000));
    const defEnd = prefill?.endTime ? new Date(prefill.endTime) : (end || new Date(defStart.getTime() + 30 * 60000));

    const isAllDay = Boolean(prefill?.allDay ?? allDay);
    document.getElementById('evAllDay').checked = isAllDay;
    document.getElementById('evCategory').value = prefill?.category || 'Meeting';
    setEditFields(prefill || { startTime: defStart, endTime: defEnd, timezone: tz });
    if (!prefill) setTimes(toLocalInputValue(defStart, tz), toLocalInputValue(defEnd, tz), isAllDay);
    const activeScope = calendarState.filters?.scope;
    const defaultScope = (!prefill && !editId && ['workspace', 'department', 'organization'].includes(activeScope))
        ? activeScope
        : 'personal';
    document.getElementById('evScope').value = prefill?.scope || defaultScope;
    document.getElementById('evVisibility').value = prefill?.visibility === 'private' ? 'private' : 'workspace';

    // Scope dropdown permissions
    const scopeEl = document.getElementById('evScope');
    for (const opt of scopeEl.options) {
        if ((opt.value === 'organization' || opt.value === 'department') && !isAdmin()) {
            opt.disabled = true;
        }
    }
    scopeEl.dispatchEvent(new Event('change'));

    if (prefill?.workspace?._id || prefill?.workspace) {
        document.getElementById('evWorkspace').value = prefill.workspace._id || prefill.workspace;
    } else if (!prefill && !editId && defaultScope === 'workspace' && calendarState.filters?.workspaceId && calendarState.filters.workspaceId !== 'ALL') {
        document.getElementById('evWorkspace').value = calendarState.filters.workspaceId;
    }

    if (prefill?.department?._id || prefill?.department) {
        document.getElementById('evDepartment').value = prefill.department._id || prefill.department;
    } else if (!prefill && !editId && defaultScope === 'department' && calendarState.filters?.departmentId && calendarState.filters.departmentId !== 'ALL') {
        document.getElementById('evDepartment').value = calendarState.filters.departmentId;
    }

    for (const att of (prefill?.attendees || [])) {
        const uid = (att.user?._id || att.user || '').toString();
        if (uid && (editId || uid !== getUserId())) selectedAttendees.add(uid);
    }

    renderAttendeePicker('');
    if (backdrop.classList.contains('hidden')) window.showAppDialog(backdrop, '#evTitle');
    else document.getElementById('evTitle').focus();
    backdrop.querySelector('aside').scrollTop = 0;
}

export function openEventDetailDrawer(rawEvent) {
    // Task Deadline -> open Task Detail Modal (single source of truth)
    if (rawEvent.sourceType === 'task') {
        openTaskDeadlineModal(rawEvent);
        return;
    }

    activeEventRecord = rawEvent;
    const backdrop = document.getElementById('eventDrawerBackdrop');
    const viewPanel = document.getElementById('eventViewMode');
    const form = document.getElementById('eventForm');

    form.classList.add('hidden');
    viewPanel.classList.remove('hidden');

    const style = CATEGORY_STYLES[rawEvent.category] || CATEGORY_STYLES['Meeting'];
    document.getElementById('eventDrawerTitle').textContent = rawEvent.title || 'Event';

    const badge = document.getElementById('evViewCategory');
    badge.textContent = rawEvent.category;
    badge.style.backgroundColor = style.bg;
    badge.style.color = style.text;
    badge.style.borderColor = style.border;

    document.getElementById('evViewTime').textContent = rawEvent.allDay
        ? `All day · ${rawEvent.allDayStartDate || formatReadableDateTime(rawEvent.startTime)}`
        : `${formatReadableDateTime(rawEvent.startTime, rawEvent.timezone)} – ${formatReadableDateTime(rawEvent.endTime, rawEvent.timezone)} (${rawEvent.timezone || 'UTC'})`;

    document.getElementById('evViewOrganizer').textContent = rawEvent.organizer?.name || 'Organizer';
    document.getElementById('evViewDesc').textContent = rawEvent.description || 'No description provided.';
    document.getElementById('evViewLocation').textContent = rawEvent.location || '—';

    const linkEl = document.getElementById('evViewLink');
    if (/^https?:\/\//i.test(rawEvent.meetingLink)) {
        linkEl.href = rawEvent.meetingLink;
        linkEl.textContent = rawEvent.meetingLink;
        linkEl.classList.remove('hidden');
    } else {
        linkEl.classList.add('hidden');
    }

    // Attendees & RSVP list
    const attList = document.getElementById('evViewAttendees');
    attList.replaceChildren();
    const myId = getUserId();
    let isInvited = false;

    for (const att of (rawEvent.attendees || [])) {
        const u = att.user || {};
        if ((u._id || att.user)?.toString() === myId) isInvited = true;
        const row = document.createElement('div');
        row.className = 'flex items-center justify-between py-1 text-xs';
        const nm = document.createElement('span');
        nm.className = 'text-ink';
        nm.textContent = u.name || u.email || 'Member';
        const rs = document.createElement('span');
        rs.className = 'text-[11px] font-medium text-slate-500';
        rs.textContent = att.rsvp;
        row.append(nm, rs);
        attList.appendChild(row);
    }
    if (!(rawEvent.attendees || []).length) {
        attList.innerHTML = '<p class="text-xs text-slate-400">No attendees invited.</p>';
    }

    // RSVP Controls for invited attendees
    const rsvpBar = document.getElementById('evRsvpBar');
    rsvpBar.classList.toggle('hidden', !isInvited);
    if (isInvited) {
        rsvpBar.querySelectorAll('[data-rsvp]').forEach((btn) => {
            const active = btn.dataset.rsvp === rawEvent.myRsvp;
            btn.setAttribute('aria-pressed', String(active));
            btn.className = active
                ? 'px-2.5 py-1 rounded-md text-xs font-semibold bg-primary text-white'
                : 'px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50';
            btn.onclick = async () => {
                try { await sendEventRsvp(rawEvent._id, btn.dataset.rsvp); }
                catch (err) { return alert(err.message); }
                rawEvent.attendees.find(a => a.user?._id === myId).rsvp = btn.dataset.rsvp;
                showToast(`RSVP updated: ${btn.dataset.rsvp}`);
                openEventDetailDrawer({ ...rawEvent, myRsvp: btn.dataset.rsvp });
                if (calendarState.calendar) calendarState.calendar.refetchEvents();
            };
        });
    }

    // Organizer / Admin controls (Admin only)
    const canModify = isAdmin() && Boolean(rawEvent.canEdit);
    const orgActions = document.getElementById('evOrganizerActions');
    orgActions.classList.toggle('hidden', !canModify);
    document.getElementById('evCancelSingleBtn').classList.toggle('hidden', !(canModify && rawEvent.isRecurringInstance));

    if (backdrop.classList.contains('hidden')) window.showAppDialog(backdrop, '#closeEventDrawerBtn');
    backdrop.querySelector('aside').scrollTop = 0;
}

function renderAttendeePicker(query) {
    const list = document.getElementById('evAttendeeList');
    const chips = document.getElementById('evSelectedAttendeesChips');
    if (!list || !chips) return;

    const organizer = document.getElementById('evEditId').value ? activeEventRecord.organizer?._id : getUserId();
    const scope = document.getElementById('evScope').value;
    const ws = calendarState.workspaces.find(w => w._id === document.getElementById('evWorkspace').value);
    const dept = document.getElementById('evDepartment').value;
    const eligible = calendarState.users.filter(u => {
        if (u._id === organizer) return false;
        if (scope === 'workspace') return ws && (ws.owner === u._id || ws.members.includes(u._id));
        if (scope === 'department') return dept && u.department === dept;
        return true;
    });
    const q = (query || '').trim().toLowerCase();
    const filtered = eligible.filter((u) => {
        if (!q) return true;
        return (u.name || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q);
    });

    chips.replaceChildren();
    for (const uid of selectedAttendees) {
        const u = eligible.find(x => x._id === uid);
        if (!u) {
            selectedAttendees.delete(uid);
            continue;
        }
        const chip = document.createElement('span');
        chip.className = 'inline-flex items-center gap-1 rounded-full bg-indigo-50 text-indigo-700 px-2 py-0.5 text-[11px] font-medium';
        chip.textContent = u.name;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.setAttribute('aria-label', 'Remove ' + u.name);
        rm.textContent = '×';
        rm.className = 'hover:text-ink font-bold ml-0.5';
        rm.onclick = () => {
            selectedAttendees.delete(uid);
            renderAttendeePicker(query);
        };
        chip.appendChild(rm);
        chips.appendChild(chip);
    }

    list.replaceChildren();
    if (!filtered.length) list.textContent = 'No matching attendees in this calendar.';
    for (const u of filtered) {
        const row = document.createElement('label');
        row.className = 'flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-slate-50 cursor-pointer text-xs';
        const left = document.createElement('span');
        left.className = 'flex items-center gap-2 min-w-0';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = selectedAttendees.has(u._id);
        cb.onchange = () => {
            if (cb.checked) selectedAttendees.add(u._id);
            else selectedAttendees.delete(u._id);
            renderAttendeePicker(query);
        };
        const nm = document.createElement('span');
        nm.className = 'truncate text-ink';
        nm.textContent = u.name;
        left.append(cb, nm);

        row.append(left);
        list.appendChild(row);
    }
}

function openTaskDeadlineModal(taskEv) {
    const modal = document.getElementById('taskDeadlineModal');
    document.getElementById('tdTitle').textContent = taskEv.title || 'Task';
    document.getElementById('tdWorkspace').textContent = taskEv.workspace?.name || 'Workspace';
    document.getElementById('tdStatus').textContent = taskEv.taskStatus || 'To Do';
    document.getElementById('tdPriority').textContent = taskEv.taskPriority || 'Medium';
    document.getElementById('tdAssignee').textContent = taskEv.assignedTo?.name || 'Unassigned';
    document.getElementById('tdDue').textContent = taskEv.allDayStartDate;
    document.getElementById('tdDesc').textContent = taskEv.description || 'No description.';

    const warnBox = document.getElementById('tdHolidayWarning');
    const warnText = document.getElementById('tdHolidayWarningText');
    if (warnBox && warnText) {
        if (taskEv.holidayWarning) {
            warnText.textContent = `This deadline falls on a non-working holiday: ${taskEv.holidayWarning.title} (${taskEv.holidayWarning.date}).`;
            warnBox.classList.remove('hidden');
        } else {
            warnBox.classList.add('hidden');
        }
    }

    if (typeof window.showAppDialog === 'function') window.showAppDialog(modal, '#closeTaskDeadlineBtn');
    else modal.classList.remove('hidden');

    document.getElementById('closeTaskDeadlineBtn').onclick = () => {
        if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
        else modal.classList.add('hidden');
    };
}
