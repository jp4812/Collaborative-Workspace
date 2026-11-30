// Calendar REST API Client

const token = localStorage.getItem('token');
if (!token) {
    window.location.href = '/signin.html';
}

export async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
        ...options,
        headers: {
            'Content-Type': 'application/json',
            'Authorization': 'Bearer ' + token,
            ...(options.headers || {})
        }
    });

    if (res.status === 401) {
        localStorage.removeItem('token');
        window.location.replace('/signin.html');
        throw new Error('Unauthorized');
    }

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
        const err = new Error(data.message || 'Request failed.');
        err.status = res.status;
        err.data = data;
        throw err;
    }
    return data;
}

export function fetchCalendarEvents(params) {
    const qs = new URLSearchParams(params);
    return apiRequest(`/api/calendar/events?${qs.toString()}`);
}

export function createCalendarEvent(payload) {
    return apiRequest('/api/calendar/events', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
}

export function updateCalendarEvent(eventId, payload) {
    return apiRequest(`/api/calendar/events/${eventId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
    });
}

export function cancelCalendarEvent(eventId, editMode = 'series', occurrenceDate = null) {
    const qs = new URLSearchParams({ editMode });
    if (occurrenceDate) qs.set('occurrenceDate', occurrenceDate);
    return apiRequest(`/api/calendar/events/${eventId}?${qs.toString()}`, {
        method: 'DELETE'
    });
}

export function sendEventRsvp(eventId, rsvp) {
    return apiRequest(`/api/calendar/events/${eventId}/rsvp`, {
        method: 'POST',
        body: JSON.stringify({ rsvp })
    });
}

export function updateTaskDeadline(taskId, dueDate) {
    return apiRequest(`/api/tasks/${taskId}`, {
        method: 'PUT',
        body: JSON.stringify({ dueDate })
    });
}

export function fetchWorkingHours() {
    return apiRequest('/api/calendar/working-hours');
}

export function saveWorkingHours(payload) {
    return apiRequest('/api/calendar/working-hours', {
        method: 'PUT',
        body: JSON.stringify(payload)
    });
}

export function findSmartSlots(payload) {
    return apiRequest('/api/calendar/smart-schedule', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
}

export function fetchDueReminders() {
    return apiRequest('/api/calendar/reminders/due');
}

export function dismissReminder(id) {
    return apiRequest(`/api/calendar/reminders/${id}/dismiss`, { method: 'POST' });
}

export function fetchHolidayMeta(countryCode = '') {
    const qs = countryCode ? `?countryCode=${encodeURIComponent(countryCode)}` : '';
    return apiRequest(`/api/calendar/holidays/meta${qs}`);
}

export function fetchHolidaySettings() {
    return apiRequest('/api/calendar/holidays/settings');
}

export function saveHolidaySettings(payload) {
    return apiRequest('/api/calendar/holidays/settings', {
        method: 'PUT',
        body: JSON.stringify(payload)
    });
}

export function fetchHolidays(params) {
    const qs = new URLSearchParams(params);
    return apiRequest(`/api/calendar/holidays?${qs.toString()}`);
}

export function createCustomHoliday(payload) {
    return apiRequest('/api/calendar/holidays', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
}

export function updateHolidayRecord(id, payload) {
    return apiRequest(`/api/calendar/holidays/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(payload)
    });
}

export function deleteHolidayRecord(id) {
    return apiRequest(`/api/calendar/holidays/${id}`, { method: 'DELETE' });
}

export function saveHolidayOverride(payload) {
    return apiRequest('/api/calendar/holidays/override', {
        method: 'POST',
        body: JSON.stringify(payload)
    });
}

export function checkHolidayDate(date) {
    return apiRequest(`/api/calendar/holidays/check?date=${encodeURIComponent(date)}`);
}
