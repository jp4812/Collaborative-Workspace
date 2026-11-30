// Smart Meeting Scheduling ("Find a time") & Employee Working Hours UI

import { findSmartSlots, fetchWorkingHours, saveWorkingHours } from './api.js';
import { calendarState, getLocalTimezone, toLocalInputValue, formatReadableDateTime, renderEmptyIllustration, showToast } from './state.js';

export function setupSmartScheduling({ getSelectedAttendeeIds, onSelectSlot }) {
    const findBtn = document.getElementById('findTimeBtn');
    const panel = document.getElementById('smartSchedulePanel');
    const slotsWrap = document.getElementById('smartSlotsList');
    const timelineWrap = document.getElementById('smartTimelineList');

    findBtn?.addEventListener('click', async () => {
        panel.classList.remove('hidden');
        slotsWrap.innerHTML = '<p class="text-xs text-slate-500 py-2">Finding optimal common slots…</p>';
        timelineWrap.replaceChildren();

        const attendeeIds = getSelectedAttendeeIds();
        const duration = Number(document.getElementById('evDurationSelect')?.value || 30);
        const startInput = document.getElementById('evStart').value;
        const tz = document.getElementById('evTimezone').value || getLocalTimezone();

        const rangeStart = startInput ? new Date(startInput) : new Date();
        const rangeEnd = new Date(rangeStart.getTime() + 5 * 24 * 3600 * 1000);

        try {
            const data = await findSmartSlots({
                attendeeIds,
                durationMinutes: duration,
                rangeStart: rangeStart.toISOString(),
                rangeEnd: rangeEnd.toISOString(),
                timezone: tz
            });

            renderTimeline(timelineWrap, data.timeline || [], rangeStart, rangeEnd);
            renderSlots(slotsWrap, data.slots || [], data.suggestions || [], tz, onSelectSlot);
        } catch (err) {
            slotsWrap.innerHTML = `<p class="text-xs text-red-600">${err.message}</p>`;
        }
    });
}

function renderTimeline(container, timeline, rangeStart, rangeEnd) {
    container.replaceChildren();
    if (!timeline.length) return;

    const totalMs = Math.max(1, rangeEnd.getTime() - rangeStart.getTime());
    const heading = document.createElement('p');
    heading.className = 'text-[11px] font-medium text-slate-500 mb-1.5';
    heading.textContent = 'Attendee Free / Busy Overview (next 5 days)';
    container.appendChild(heading);

    for (const person of timeline) {
        const row = document.createElement('div');
        row.className = 'nx-fb-row text-[11px] mb-1.5';

        const nameEl = document.createElement('span');
        nameEl.className = 'truncate text-slate-700 font-medium';
        nameEl.textContent = person.name;
        nameEl.title = `${person.name} (${person.timezone} · ${person.availabilityStatus})`;

        const track = document.createElement('div');
        track.className = 'nx-fb-track';

        for (const block of (person.busyBlocks || [])) {
            const bStart = Math.max(rangeStart.getTime(), new Date(block.start).getTime());
            const bEnd = Math.min(rangeEnd.getTime(), new Date(block.end).getTime());
            if (bEnd <= bStart) continue;
            const leftPct = ((bStart - rangeStart.getTime()) / totalMs) * 100;
            const widthPct = Math.max(1.5, ((bEnd - bStart) / totalMs) * 100);
            const seg = document.createElement('div');
            seg.className = 'nx-fb-busy';
            seg.style.left = `${leftPct}%`;
            seg.style.width = `${widthPct}%`;
            seg.title = 'Busy';
            track.appendChild(seg);
        }

        row.append(nameEl, track);
        container.appendChild(row);
    }
}

function renderSlots(container, slots, suggestions, tz, onSelectSlot) {
    container.replaceChildren();
    if (!slots.length) {
        renderEmptyIllustration(
            container,
            'cal-empty-slot',
            'No common time slots found',
            suggestions.join(' ') || 'Try adjusting attendees, duration, or dates.'
        );
        return;
    }

    const grid = document.createElement('div');
    grid.className = 'grid grid-cols-1 sm:grid-cols-2 gap-2';

    for (const slot of slots) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'rounded-lg border border-indigo-200 bg-indigo-50/50 hover:bg-indigo-100/70 p-2 text-left transition duration-150';

        const timeEl = document.createElement('div');
        timeEl.className = 'text-xs font-semibold text-ink';
        timeEl.textContent = formatReadableDateTime(slot.start, tz);

        const metaEl = document.createElement('div');
        metaEl.className = 'text-[11px] text-indigo-700 mt-0.5';
        metaEl.textContent = (slot.reasons || []).slice(0, 2).join(' · ');

        btn.append(timeEl, metaEl);
        btn.addEventListener('click', () => {
            document.getElementById('evStart').value = toLocalInputValue(slot.start, tz);
            document.getElementById('evEnd').value = toLocalInputValue(slot.end, tz);
            if (onSelectSlot) onSelectSlot(slot);
            showToast('Selected recommended time slot.');
        });
        grid.appendChild(btn);
    }

    container.appendChild(grid);
}

// Working Hours Modal Setup
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function setupWorkingHoursModal() {
    const modal = document.getElementById('workingHoursModal');
    const openBtn = document.getElementById('openWorkingHoursBtn');
    const closeBtn = document.getElementById('closeWorkingHoursBtn');
    const form = document.getElementById('workingHoursForm');
    const rowsWrap = document.getElementById('workingHoursRows');
    const tzInput = document.getElementById('whTimezone');

    openBtn?.addEventListener('click', async () => {
        if (typeof window.showAppDialog === 'function') window.showAppDialog(modal, '#whTimezone');
        else modal.classList.remove('hidden');

        try {
            const data = await fetchWorkingHours();
            const wh = data.workingHours;
            calendarState.workingHours = wh;
            tzInput.value = wh.timezone && wh.timezone !== 'UTC' ? wh.timezone : getLocalTimezone();
            renderScheduleRows(rowsWrap, wh.weeklySchedule || []);
        } catch (err) {
            rowsWrap.innerHTML = `<p class="text-xs text-red-600">${err.message}</p>`;
        }
    });

    closeBtn?.addEventListener('click', () => {
        if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
        else modal.classList.add('hidden');
    });

    form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const weeklySchedule = [];
        rowsWrap.querySelectorAll('[data-day-row]').forEach((row) => {
            const dayOfWeek = Number(row.dataset.dayRow);
            const enabled = row.querySelector('.wh-enabled').checked;
            const startTime = row.querySelector('.wh-start').value || '09:00';
            const endTime = row.querySelector('.wh-end').value || '17:00';
            weeklySchedule.push({ dayOfWeek, enabled, startTime, endTime });
        });

        try {
            await saveWorkingHours({
                timezone: tzInput.value.trim() || getLocalTimezone(),
                weeklySchedule
            });
            if (typeof window.closeAppDialog === 'function') window.closeAppDialog(modal);
            else modal.classList.add('hidden');
            showToast('Working hours updated.');
        } catch (err) {
            alert(err.message);
        }
    });
}

function renderScheduleRows(container, schedule) {
    container.replaceChildren();
    const byDay = new Map(schedule.map((d) => [d.dayOfWeek, d]));
    for (let day = 0; day < 7; day++) {
        const cfg = byDay.get(day) || { dayOfWeek: day, enabled: day >= 1 && day <= 5, startTime: '09:00', endTime: '17:00' };
        const row = document.createElement('div');
        row.dataset.dayRow = String(day);
        row.className = 'flex items-center justify-between gap-2 py-1.5 text-xs';
        row.innerHTML = `
            <label class="inline-flex items-center gap-2 w-28 font-medium text-ink">
                <input type="checkbox" class="wh-enabled rounded border-slate-300 text-primary" ${cfg.enabled ? 'checked' : ''}>
                <span>${DAYS[day]}</span>
            </label>
            <div class="flex items-center gap-1.5">
                <input type="time" class="wh-start form-input text-xs py-1 px-2" value="${cfg.startTime || '09:00'}">
                <span class="text-slate-400">–</span>
                <input type="time" class="wh-end form-input text-xs py-1 px-2" value="${cfg.endTime || '17:00'}">
            </div>
        `;
        container.appendChild(row);
    }
}
