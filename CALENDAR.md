# Nexus Calendar handoff

## Presentation setup

Use Node 26 or later, MongoDB, the existing JWT configuration and the dependencies in `package-lock.json`. Run `npm ci` in a fresh checkout and `npm start` against the intended database. The existing production server also requires an OTP secret. The calendar uses Express, express-rate-limit, Mongoose, jsonwebtoken, Luxon, rrule, date-holidays and the existing Nodemailer service. No new package or database migration is required.

The browser loads FullCalendar 6, Lucide, Tailwind, Luxon, RRule and fonts from the existing CDNs. Check network access at the venue. Sign in with an active organization account. In **Holiday Settings**, an admin can choose a country, region and timezone. A blank country shows custom holidays only. Each user can toggle national, regional, company and optional holidays separately.

## What changed

- [x] Restored desktop view controls and added the missing calendar sidebar and Today controls. Kept the navy navigation, layout, typography, colours and category styles. Month, Week, Day and weekly Agenda use FullCalendar. The date picker, search, filters, upcoming list and mobile controls share calendar state.
- [x] Added role-aware calendar options and server-side membership checks. All Calendars combines authorized entries. My Calendar shows organized or invited events, assigned deadlines and existing personal leave. Workspace and Department use the selected membership. Organization shows shared organization events. Holidays are a separate overlay.
- [x] Fixed event creation, editing, detail and duplicate flows. Cancel marks a series cancelled or records a single exception. Delete permanently removes a scheduled event or entire series and its reminders. Both actions require confirmation in the drawer.
- [x] Restricted attendee selection by scope. Invitations appear in My Calendar with Pending, Accepted, Tentative and Declined responses. Email depends on SMTP configuration.
- [x] Kept Kanban as the source of deadlines. The calendar reads current task dates and presents them as read-only all-day entries. Changes refresh on return to the tab and at one-minute intervals while visible.
- [x] Kept public, regional and custom holiday support, per-user visibility settings and admin overrides. Calendar entries are read-only. Admins manage holidays in settings.
- [x] Preserved series settings on edit, corrected recurring all-day dates, and handled moved occurrences and daylight saving. Added validation, keyboard focus handling, loading and error feedback, and empty states.
- [x] Removed Find a Time, availability analysis, conflict checks, slot suggestions and their scheduling service, routes and controls. Existing leave data is untouched.

## Architecture and permissions

Vanilla JavaScript modules connect FullCalendar to two range sources, events and holidays. The event drawer handles invitations and changes. Express authenticates the JWT, checks the current active user and organization in MongoDB, then applies scope and visibility rules. The server expands recurring events in the requested range, merges read-only task and leave entries and returns occurrence IDs and edit permissions. Holiday generation combines date-holidays with organization settings and overrides.

Admins and Super Admins can manage shared events across their organization. Only an admin organizer can change a personal or private event. Employees use the existing Member role. Employees can read authorized events and RSVP to invitations. Workspace and department invitations require current membership, even for private events. An invitation does not grant membership. The User schema now accepts Super Admin. Account provisioning remains unchanged.

Timed events are stored as instants, rendered in the viewer's local time and edited in the event timezone. All-day entries use calendar dates with an exclusive end. For a one-day event on May 1, the end date is May 2.

## API

All routes below use the `/api/calendar` prefix and require a bearer token. Range reads accept ISO start and end values up to 370 days apart.

| Method and path | Purpose |
| --- | --- |
| GET `/options` | Current user, accessible workspaces and departments, plus active attendee choices for admins |
| GET `/events` | Range, scope, workspaceId, departmentId, category, attendeeId, ownership, rsvp, includeTasks and search filters |
| POST `/events` | Create an event with attendees, recurrence and reminders |
| PATCH `/events/:id` | Update the series or use `editMode=single` and `occurrenceDate` in the JSON body |
| DELETE `/events/:id` | Cancel by default, cancel one with `?editMode=single&occurrenceDate=YYYY-MM-DD`, permanently delete with `?editMode=delete` |
| POST `/events/:id/rsvp` | Respond as the signed-in invitee |
| GET `/reminders/due`, POST `/reminders/:id/dismiss` | Read and dismiss the caller's reminders |
| GET `/holidays/meta`, GET or PUT `/holidays/settings` | Countries, regions and organization configuration |
| GET `/holidays`, GET `/holidays/check` | Read the overlay or check a date |
| POST `/holidays`, POST `/holidays/override` | Create a custom holiday or override a generated entry |
| PATCH or DELETE `/holidays/:id` | Modify or remove a stored holiday record |

## MongoDB models

| Model | Calendar use |
| --- | --- |
| CalendarEvent | Organization, scope, organizer, times, visibility, category, attendees and responses, recurrence, exceptions, reminders and cancellation state |
| EventReminder | Per-user occurrence keys and persistent dismissal state |
| Organization, OrganizationHoliday | Calendar settings, custom dates, overrides and exclusions |
| User, Workspace, Department | Role, active status, ownership, membership and organization boundaries |
| Task, EmployeeWorkingHours | Read-only deadline and existing personal leave sources |

## Verification and limits

Run `node --test tests/calendar.test.js` with `mongod` on PATH and local sockets enabled. The suite starts and cleans up a temporary database. It covers role enforcement with stale token claims, organization and membership isolation, scope changes, RSVP, reminders, task changes, holidays, cancellation, deletion, moved occurrences and daylight saving.

The API suite passed on Node 26.15 and 22.22. The locked date-holidays and caldate packages declare Node 26 as their minimum. A separate temporary Chromium run used local copies of browser libraries and test accounts. It exercised desktop and mobile navigation, all views, recurring creation and editing, employee RSVP, search, holiday creation and toggling, cancellation and deletion. Live CDN delivery, SMTP delivery and production data were not tested.

The drawer supports daily, weekly, monthly and yearly repeats with a count or end date. A single occurrence can change its text, location, link and times. Invitations, RSVP, category and reminders apply to the series. Reminders are checked while the calendar is open. There is no background delivery, external calendar integration or automatic scheduling.

## Files

- UI and client logic changed in `public/calendar.html`, `public/css/calendar.css` and `public/js/calendar/{api,drawer,holidays,main,state}.js`.
- Backend changes are in `routes/calendarRoutes.js`, `models/User.js` and `services/{calendarRecurrence,holiday,reminder}.service.js`.
- Removed `public/js/calendar/smartSchedule.js` and `services/scheduling.service.js`.
- Added `tests/calendar.test.js` and this handoff.
