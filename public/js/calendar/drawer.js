// Right-Side Event Drawer (Create, View, Edit, Duplicate, Cancel, RSVP, Recurrence, Task Detail)

import {
    createCalendarEvent,
    updateCalendarEvent,
    cancelCalendarEvent,
    sendEventRsvp,
    updateTaskDeadline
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
import { setupSmartScheduling } from './smartSchedule.js';

let activeEventRecord = null;
let selectedAttendees = new Set();
let pendingConflictConfirm = false;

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
        const end = new Date(new Date(sVal).getTime() + mins * 60000);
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

    // Smart scheduling ("Find a time")
    setupSmartScheduling({
        getSelectedAttendeeIds: () => Array.from(selectedAttendees),
        onSelectSlot: () => {
            pendingConflictConfirm = false;
            document.getElementById('evConflictBox')?.classList.add('hidden');
        }
    });

    form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const errBox = document.getElementById('evErrorBox');
        const conflictBox = document.getElementById('evConflictBox');
        errBox.classList.add('hidden');

        const tz = document.getElementById('evTimezone').value || getLocalTimezone();
        const allDay = document.getElementById('evAllDay').checked;
        const startVal = document.getElementById('evStart').value;
        const endVal = document.getElementById('evEnd').value;

        let startTime = startVal ? new Date(startVal) : null;
        let endTime = endVal ? new Date(endVal) : null;
        if (window.luxon?.DateTime && startVal && endVal) {
            startTime = window.luxon.DateTime.fromISO(startVal, { zone: tz }).toJSDate();
            endTime = window.luxon.DateTime.fromISO(endVal, { zone: tz }).toJSDate();
        }

        const freq = document.getElementById('evRecurrenceFreq').value;
        const untilVal = document.getElementById('evRecurrenceUntil').value;
        const countVal = document.getElementById('evRecurrenceCount').value;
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
            errBox.textContent = 'Please select a workspace for this workspace event.';
            errBox.classList.remove('hidden');
            return;
        }
        if (scopeVal === 'department' && !deptVal) {
            errBox.textContent = 'Please select a department for this department event.';
            errBox.classList.remove('hidden');
            return;
        }

        const payload = {
            title: document.getElementById('evTitle').value.trim(),
            description: document.getElementById('evDesc').value.trim(),
            category: document.getElementById('evCategory').value,
            startTime: startTime?.toISOString(),
            endTime: endTime?.toISOString(),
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
            confirmConflict: pendingConflictConfirm
        };

        const editId = document.getElementById('evEditId').value;
        const editMode = document.getElementById('evEditMode')?.value || 'series';
        const occurrenceDate = document.getElementById('evOccurrenceDate')?.value || null;

        try {
            if (editId) {
                await updateCalendarEvent(editId, { ...payload, editMode, occurrenceDate });
                showToast('Event updated.');
            } else {
                await createCalendarEvent(payload);
                showToast('Event created.');
            }
            pendingConflictConfirm = false;
            closeDrawer();
            onRefreshCalendar();
        } catch (err) {
            if (err.status === 409 && err.data?.conflictWarning) {
                conflictBox.classList.remove('hidden');
                const list = document.getElementById('evConflictList');
                list.replaceChildren();
                for (const c of (err.data.conflicts || [])) {
                    const li = document.createElement('li');
                    li.textContent = c.reason;
                    list.appendChild(li);
                }
                pendingConflictConfirm = true;
                return;
            }
            errBox.textContent = err.message;
            errBox.classList.remove('hidden');
        }
    });

    // Cancel / Delete / Duplicate buttons inside view mode
    document.getElementById('evDuplicateBtn')?.addEventListener('click', () => {
        if (!activeEventRecord) return;
        const copy = { ...activeEventRecord, _id: null, title: `${activeEventRecord.title} (Copy)` };
        openCreateEventDrawer({ prefill: copy });
    });

    document.getElementById('evCancelSeriesBtn')?.addEventListener('click', async () => {
        if (!activeEventRecord?._id) return;
        if (!confirm('Cancel this event? Attendees will be notified.')) return;
        await cancelCalendarEvent(activeEventRecord._id, 'series');
        showToast('Event cancelled.');
        closeDrawer();
        onRefreshCalendar();
    });

    document.getElementById('evCancelSingleBtn')?.addEventListener('click', async () => {
        if (!activeEventRecord?._id || !activeEventRecord.occurrenceDate) return;
        if (!confirm('Cancel only this occurrence?')) return;
        await cancelCalendarEvent(activeEventRecord._id, 'single', activeEventRecord.occurrenceDate);
        showToast('Occurrence cancelled.');
        closeDrawer();
        onRefreshCalendar();
    });

    document.getElementById('evSwitchToEditBtn')?.addEventListener('click', () => {
        if (!activeEventRecord) return;
        openCreateEventDrawer({ prefill: activeEventRecord, editId: activeEventRecord._id });
    });
}

export function closeDrawer() {
    document.getElementById('eventDrawerBackdrop')?.classList.add('hidden');
    pendingConflictConfirm = false;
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
    document.getElementById('evConflictBox').classList.add('hidden');
    document.getElementById('smartSchedulePanel').classList.add('hidden');
    pendingConflictConfirm = false;

    form.reset();
    selectedAttendees = new Set();

    const tz = prefill?.timezone || getLocalTimezone();
    document.getElementById('evTimezone').value = tz;
    document.getElementById('evEditId').value = editId || '';
    document.getElementById('evOccurrenceDate').value = prefill?.occurrenceDate || '';
    document.getElementById('evEditModeWrap').classList.toggle('hidden', !(editId && prefill?.isRecurringInstance));

    titleEl.textContent = editId ? 'Edit Event' : 'New Event';

    const defStart = prefill?.startTime ? new Date(prefill.startTime) : (start || new Date(Math.ceil(Date.now() / 1800000) * 1800000));
    const defEnd = prefill?.endTime ? new Date(prefill.endTime) : (end || new Date(defStart.getTime() + 30 * 60000));

    document.getElementById('evTitle').value = prefill?.title || '';
    document.getElementById('evCategory').value = prefill?.category || 'Meeting';
    document.getElementById('evStart').value = toLocalInputValue(defStart, tz);
    document.getElementById('evEnd').value = toLocalInputValue(defEnd, tz);
    document.getElementById('evAllDay').checked = Boolean(prefill?.allDay ?? allDay);
    document.getElementById('evDesc').value = prefill?.description || '';
    document.getElementById('evLocation').value = prefill?.location || '';
    document.getElementById('evMeetingLink').value = prefill?.meetingLink || '';
    const activeScope = calendarState.filters?.scope;
    const defaultScope = (!prefill && !editId && ['workspace', 'department', 'organization'].includes(activeScope))
        ? activeScope
        : 'personal';
    document.getElementById('evScope').value = prefill?.scope || defaultScope;
    document.getElementById('evVisibility').value = prefill?.visibility || 'workspace';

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
        if (uid && uid !== getUserId()) selectedAttendees.add(uid);
    }

    renderAttendeePicker('');
    backdrop.classList.remove('hidden');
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
    if (rawEvent.meetingLink) {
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
            btn.className = active
                ? 'px-2.5 py-1 rounded-md text-xs font-semibold bg-primary text-white'
                : 'px-2.5 py-1 rounded-md text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50';
            btn.onclick = async () => {
                await sendEventRsvp(rawEvent._id, btn.dataset.rsvp);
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

    backdrop.classList.remove('hidden');
}

function renderAttendeePicker(query) {
    const list = document.getElementById('evAttendeeList');
    const chips = document.getElementById('evSelectedAttendeesChips');
    if (!list || !chips) return;

    const myId = getUserId();
    const q = (query || '').trim().toLowerCase();
    const filtered = calendarState.users.filter((u) => {
        if (u._id === myId || u.status === 'Deactivated') return false;
        if (!q) return true;
        return (u.name || '').toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q);
    });

    chips.replaceChildren();
    for (const uid of selectedAttendees) {
        const u = calendarState.users.find((x) => x._id === uid);
        if (!u) continue;
        const chip = document.createElement('span');
        chip.className = 'inline-flex items-center gap-1 rounded-full bg-indigo-50 text-indigo-700 px-2 py-0.5 text-[11px] font-medium';
        chip.textContent = u.name;
        const rm = document.createElement('button');
        rm.type = 'button';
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
    for (const u of filtered.slice(0, 12)) {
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

        const avail = document.createElement('span');
        avail.className = 'text-[10px] text-slate-400 shrink-0';
        avail.textContent = u.availability?.status || 'Available';

        row.append(left, avail);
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
    document.getElementById('tdDue').textContent = formatReadableDateTime(taskEv.startTime);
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

    const reschedWrap = document.getElementById('tdRescheduleWrap');
    const newDueInput = document.getElementById('tdNewDueInput');
    const updateDueBtn = document.getElementById('tdUpdateDueBtn');
    if (reschedWrap && newDueInput && updateDueBtn) {
        const canEdit = isAdmin() && Boolean(taskEv.canEdit);
        reschedWrap.classList.toggle('hidden', !canEdit);
        if (canEdit) {
            newDueInput.value = taskEv.allDayStartDate || (taskEv.startTime ? new Date(taskEv.startTime).toISOString().slice(0, 10) : '');
            updateDueBtn.onclick = async () => {
                if (!newDueInput.value) return;
                try {
                    await updateTaskDeadline(taskEv._id, `${newDueInput.value}T17:00:00.000Z`);
                    showToast('Task deadline updated.');
                    if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
                    else modal.classList.add('hidden');
                    calendarState.calendar?.refetchEvents();
                } catch (err) {
                    alert(err.message);
                }
            };
        }
    }

    if (typeof window.showAppDialog === 'function') window.showAppDialog(modal, '#closeTaskDeadlineBtn');
    else modal.classList.remove('hidden');

    document.getElementById('closeTaskDeadlineBtn').onclick = () => {
        if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
        else modal.classList.add('hidden');
    };
}
