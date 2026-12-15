const Holidays = require('date-holidays');
const { DateTime } = require('luxon');
const Organization = require('../models/Organization');
const OrganizationHoliday = require('../models/OrganizationHoliday');

const DEFAULT_CALENDAR_SETTINGS = {
    countryCode: '',
    regionCode: '',
    timezone: 'UTC',
    workingDays: [1, 2, 3, 4, 5],
    includePublicHolidays: true,
    includeRegionalHolidays: true,
    includeOptionalHolidays: false,
    optionalHolidaysAreWorking: true
};

// In-memory cache: `${countryCode}::${regionCode}::${year}` -> Array<RawGeneratedHoliday>
const holidayYearCache = new Map();
const MAX_CACHE_ENTRIES = 250;

function setCacheEntry(key, value) {
    if (holidayYearCache.size >= MAX_CACHE_ENTRIES) {
        const firstKey = holidayYearCache.keys().next().value;
        if (firstKey) holidayYearCache.delete(firstKey);
    }
    holidayYearCache.set(key, value);
}

function slugifyName(name) {
    return String(name || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)+/g, '')
        .slice(0, 48);
}

function getCountries() {
    const hd = new Holidays();
    const raw = hd.getCountries() || {};
    return Object.entries(raw)
        .map(([code, name]) => ({ code, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function getRegions(countryCode) {
    if (!countryCode) return [];
    const hd = new Holidays();
    const raw = hd.getStates(String(countryCode).toUpperCase()) || {};
    return Object.entries(raw)
        .map(([code, name]) => ({ code, name }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

function getCountryAndRegionNames(countryCode, regionCode) {
    const cc = (countryCode || '').toUpperCase();
    const rc = (regionCode || '').toUpperCase();
    if (!cc) return { countryName: '', regionName: '' };
    const hd = new Holidays();
    const countries = hd.getCountries() || {};
    const countryName = countries[cc] || cc;
    let regionName = '';
    if (rc) {
        const states = hd.getStates(cc) || {};
        regionName = states[rc] || rc;
    }
    return { countryName, regionName };
}

function mapRawHolidayType(rawType, isRegionalOnly) {
    const t = String(rawType || '').toLowerCase();
    if (t === 'optional' || t === 'observance') return 'optional';
    if (isRegionalOnly) return 'regional';
    return 'public';
}

/**
 * Generate and cache auto-holidays for a single year, deduplicating national vs regional.
 */
function generateYearHolidays(countryCode, regionCode, year) {
    const cc = String(countryCode || '').trim().toUpperCase();
    const rc = String(regionCode || '').trim().toUpperCase();
    if (!cc) return [];

    const cacheKey = `${cc}::${rc || '_'}::${year}`;
    if (holidayYearCache.has(cacheKey)) {
        return holidayYearCache.get(cacheKey);
    }

    const { countryName, regionName } = getCountryAndRegionNames(cc, rc);
    const nationalHd = new Holidays(cc);
    const nationalList = nationalHd.getHolidays(year) || [];
    const nationalKeys = new Set(
        nationalList.map((h) => `${String(h.date).slice(0, 10)}::${slugifyName(h.name)}`)
    );

    let combined = [];
    if (rc) {
        const regionalHd = new Holidays(cc, rc);
        const regionalList = regionalHd.getHolidays(year) || [];
        combined = regionalList;
    } else {
        combined = nationalList;
    }

    const seen = new Set();
    const results = [];

    for (const h of combined) {
        const dateStr = String(h.date || '').slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) continue;

        const slug = slugifyName(h.name);
        const dedupeKey = `${dateStr}::${slug}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        const isRegionalOnly = Boolean(rc) && !nationalKeys.has(dedupeKey);
        const holidayType = mapRawHolidayType(h.type, isRegionalOnly);
        const holidayKey = `${cc}${rc ? `-${rc}` : ''}::${dateStr}::${slug}`;

        results.push({
            holidayKey,
            title: h.name,
            date: dateStr,
            originalDate: dateStr,
            holidayType,
            rawType: h.type || 'public',
            holidaySource: 'date-holidays',
            countryCode: cc,
            countryName,
            regionCode: isRegionalOnly ? rc : '',
            regionName: isRegionalOnly ? regionName : '',
            description: h.note || ''
        });
    }

    setCacheEntry(cacheKey, results);
    return results;
}

function nextDayIso(dateStr) {
    return DateTime.fromISO(dateStr, { zone: 'UTC' }).plus({ days: 1 }).toISODate();
}

async function getOrganizationHolidayConfig(organizationId) {
    const org = await Organization.findById(organizationId, 'orgName calendarSettings').lean();
    const settings = {
        ...DEFAULT_CALENDAR_SETTINGS,
        ...(org?.calendarSettings || {}),
        workingDays: Array.isArray(org?.calendarSettings?.workingDays) && org.calendarSettings.workingDays.length
            ? org.calendarSettings.workingDays
            : DEFAULT_CALENDAR_SETTINGS.workingDays
    };
    const { countryName, regionName } = getCountryAndRegionNames(settings.countryCode, settings.regionCode);
    return {
        orgName: org?.orgName || 'Organization',
        settings,
        countryName,
        regionName
    };
}

async function updateOrganizationHolidayConfig(organizationId, updates = {}) {
    const allowed = {};
    if (updates.countryCode !== undefined) allowed['calendarSettings.countryCode'] = String(updates.countryCode || '').trim().toUpperCase();
    if (updates.regionCode !== undefined) allowed['calendarSettings.regionCode'] = String(updates.regionCode || '').trim().toUpperCase();
    if (updates.timezone !== undefined) allowed['calendarSettings.timezone'] = String(updates.timezone || 'UTC').trim() || 'UTC';
    if (Array.isArray(updates.workingDays)) {
        allowed['calendarSettings.workingDays'] = Array.from(
            new Set(updates.workingDays.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))
        ).sort((a, b) => a - b);
    }
    if (updates.includePublicHolidays !== undefined) allowed['calendarSettings.includePublicHolidays'] = Boolean(updates.includePublicHolidays);
    if (updates.includeRegionalHolidays !== undefined) allowed['calendarSettings.includeRegionalHolidays'] = Boolean(updates.includeRegionalHolidays);
    if (updates.includeOptionalHolidays !== undefined) allowed['calendarSettings.includeOptionalHolidays'] = Boolean(updates.includeOptionalHolidays);
    if (updates.optionalHolidaysAreWorking !== undefined) allowed['calendarSettings.optionalHolidaysAreWorking'] = Boolean(updates.optionalHolidaysAreWorking);

    await Organization.findByIdAndUpdate(organizationId, { $set: allowed }, { runValidators: true });
    return getOrganizationHolidayConfig(organizationId);
}

/**
 * Resolve all holidays (auto-generated + overrides + custom company holidays) for [rangeStart, rangeEnd].
 */
async function getHolidaysForRange({ organizationId, rangeStart, rangeEnd, includeDisabled = false }) {
    const { settings, countryName, regionName } = await getOrganizationHolidayConfig(organizationId);
    const tz = settings.timezone || 'UTC';

    const startDt = DateTime.fromJSDate(new Date(rangeStart), { zone: tz }).minus({ days: 1 });
    const endDt = DateTime.fromJSDate(new Date(rangeEnd), { zone: tz }).plus({ days: 1 });
    const startDateStr = startDt.toISODate();
    const endDateStr = endDt.toISODate();

    const years = new Set();
    for (let year = startDt.year; year <= endDt.year; year++) years.add(year);

    const orgHolidays = await OrganizationHoliday.find({ organization: organizationId }).lean();
    const overrideByKey = new Map();
    const customList = [];

    for (const doc of orgHolidays) {
        if (doc.source === 'override' && doc.holidayKey) {
            overrideByKey.set(doc.holidayKey, doc);
            if (doc.originalDate && doc.date >= startDateStr && doc.date <= endDateStr) {
                years.add(Number(doc.originalDate.slice(0, 4)));
            }
        } else if (doc.source === 'custom') {
            customList.push(doc);
        }
    }

    const resolved = [];

    // 1. Auto-generated holidays for every year in range
    if (settings.countryCode) {
        for (const y of years) {
            const generated = generateYearHolidays(settings.countryCode, settings.regionCode, y);
            for (const g of generated) {
                const ov = overrideByKey.get(g.holidayKey);
                const effectiveDate = ov?.date || g.date;
                if (effectiveDate < startDateStr || effectiveDate > endDateStr) continue;

                const isExcluded = Boolean(ov?.isExcluded);
                if (isExcluded && !includeDisabled) continue;

                const effectiveType = ov?.holidayType || g.holidayType;
                if (!includeDisabled) {
                    if (effectiveType === 'public' && !settings.includePublicHolidays) continue;
                    if (effectiveType === 'regional' && !settings.includeRegionalHolidays) continue;
                    if (effectiveType === 'optional' && !settings.includeOptionalHolidays) continue;
                }

                const defaultNonWorking = effectiveType === 'optional'
                    ? !settings.optionalHolidaysAreWorking
                    : true;
                const isNonWorkingDay = ov && typeof ov.isNonWorkingDay === 'boolean'
                    ? ov.isNonWorkingDay
                    : defaultNonWorking;

                resolved.push({
                    _id: ov?._id || null,
                    holidayKey: g.holidayKey,
                    occurrenceId: `holiday::${g.holidayKey}`,
                    sourceType: 'holiday',
                    title: ov?.title || g.title,
                    date: effectiveDate,
                    originalDate: g.originalDate,
                    allDay: true,
                    allDayStartDate: effectiveDate,
                    allDayEndDate: nextDayIso(effectiveDate),
                    holidayType: effectiveType,
                    holidaySource: ov ? 'override' : 'date-holidays',
                    countryCode: g.countryCode,
                    countryName: g.countryName,
                    regionCode: g.regionCode || settings.regionCode,
                    regionName: g.regionName || (effectiveType === 'regional' ? regionName : ''),
                    isNonWorkingDay,
                    isExcluded,
                    isOverridden: Boolean(ov),
                    description: ov?.description || g.description || '',
                    canEdit: false
                });
            }
        }
    }

    // 2. Custom company / missing regional holidays
    for (const c of customList) {
        if (c.isExcluded && !includeDisabled) continue;
        if (c.date < startDateStr || c.date > endDateStr) continue;

        if (!includeDisabled) {
            if (c.holidayType === 'public' && !settings.includePublicHolidays) continue;
            if (c.holidayType === 'regional' && !settings.includeRegionalHolidays) continue;
            if (c.holidayType === 'optional' && !settings.includeOptionalHolidays) continue;
        }

        resolved.push({
            _id: c._id,
            holidayKey: `custom::${c._id}`,
            occurrenceId: `holiday::custom::${c._id}`,
            sourceType: 'holiday',
            title: c.title,
            date: c.date,
            originalDate: c.date,
            allDay: true,
            allDayStartDate: c.date,
            allDayEndDate: nextDayIso(c.date),
            holidayType: c.holidayType || 'company',
            holidaySource: 'custom',
            countryCode: c.countryCode || settings.countryCode,
            countryName: countryName || '',
            regionCode: c.regionCode || settings.regionCode,
            regionName: regionName || '',
            isNonWorkingDay: typeof c.isNonWorkingDay === 'boolean' ? c.isNonWorkingDay : true,
            isExcluded: Boolean(c.isExcluded),
            isOverridden: false,
            description: c.description || '',
            canEdit: false
        });
    }

    resolved.sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    return { holidays: resolved, settings, countryName, regionName };
}

/**
 * Returns a Map<YYYY-MM-DD, Holiday[]> for all non-working holidays in [rangeStart, rangeEnd].
 */
async function getNonWorkingHolidayMap({ organizationId, rangeStart, rangeEnd }) {
    const { holidays, settings } = await getHolidaysForRange({
        organizationId,
        rangeStart,
        rangeEnd,
        includeDisabled: false
    });
    const map = new Map();
    for (const h of holidays) {
        if (!h.isNonWorkingDay || h.isExcluded) continue;
        if (!map.has(h.date)) map.set(h.date, []);
        map.get(h.date).push(h);
    }
    return { map, settings };
}

/**
 * Check if a given Date falls on any holiday (especially non-working) in the org's timezone.
 */
async function checkDateHolidayStatus({ organizationId, date }) {
    const { settings } = await getOrganizationHolidayConfig(organizationId);
    const tz = settings.timezone || 'UTC';
    const dt = DateTime.fromISO(String(date), { zone: tz });
    if (!dt.isValid) return { holidays: [], nonWorkingHolidays: [], dateStr: null };

    const dateStr = dt.toISODate();
    const dayStart = dt.startOf('day').toJSDate();
    const dayEnd = dt.endOf('day').toJSDate();
    const { holidays } = await getHolidaysForRange({
        organizationId,
        rangeStart: dayStart,
        rangeEnd: dayEnd,
        includeDisabled: false
    });

    const onDate = holidays.filter((h) => h.date === dateStr && !h.isExcluded);
    const nonWorking = onDate.filter((h) => h.isNonWorkingDay);
    return {
        dateStr,
        timezone: tz,
        holidays: onDate,
        nonWorkingHolidays: nonWorking
    };
}

module.exports = {
    DEFAULT_CALENDAR_SETTINGS,
    getCountries,
    getRegions,
    getCountryAndRegionNames,
    getOrganizationHolidayConfig,
    updateOrganizationHolidayConfig,
    getHolidaysForRange,
    getNonWorkingHolidayMap,
    checkDateHolidayStatus
};
