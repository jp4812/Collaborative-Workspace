const User = require('../models/User');
const Task = require('../models/Task');
const Workspace = require('../models/Workspace');

const DEFAULT_WEIGHTS = {
    skills: 0.40,
    workload: 0.25,
    availability: 0.20,
    department: 0.15
};

const AVAILABILITY_SCORES = {
    'Available': 1.0,
    'Busy': 0.55,
    'Focus Mode': 0.35,
    'On Leave': 0.05
};

function getEffectiveAvailability(avail) {
    if (!avail || !avail.status) return 'Available';
    if (avail.expiresAt && new Date(avail.expiresAt) <= new Date()) return 'Available';
    return avail.status;
}

/**
 * Advisory rule-based employee recommender for task assignment.
 * Workspace membership and Active account status are mandatory eligibility filters.
 * Missing signals (e.g., no requiredSkills or no departmentId) are excluded from the denominator
 * rather than penalizing candidates.
 */
async function recommendAssignees({
    organizationId,
    workspaceId,
    requiredSkills = [],
    departmentId = null,
    weights = DEFAULT_WEIGHTS
}) {
    const workspace = await Workspace.findById(workspaceId).lean();
    if (!workspace) {
        const err = new Error('Workspace not found.');
        err.status = 404;
        throw err;
    }

    if (organizationId && workspace.organization && workspace.organization.toString() !== organizationId.toString()) {
        const err = new Error('Access denied to this workspace.');
        err.status = 403;
        throw err;
    }

    const eligibleIds = Array.from(
        new Set([workspace.owner, ...(workspace.members || [])].filter(Boolean).map((id) => id.toString()))
    );

    if (eligibleIds.length === 0) return [];

    const candidates = await User.find(
        {
            _id: { $in: eligibleIds },
            ...(organizationId ? { organization: organizationId } : {}),
            status: { $ne: 'Deactivated' }
        },
        'name email role avatarUrl department designation skills availability weeklyCapacityHours'
    )
        .populate('department', 'name color')
        .populate('designation', 'title')
        .lean();

    if (candidates.length === 0) return [];

    const candidateIds = candidates.map((c) => c._id);
    const activeTasks = await Task.aggregate([
        { $match: { assignedTo: { $in: candidateIds }, status: { $ne: 'Completed' } } },
        {
            $group: {
                _id: '$assignedTo',
                activeCount: { $sum: 1 },
                estimatedHours: { $sum: { $ifNull: ['$estimatedHours', 0] } }
            }
        }
    ]);

    const workloadMap = new Map(activeTasks.map((t) => [t._id.toString(), t]));
    const maxTasks = Math.max(1, ...candidates.map((c) => workloadMap.get(c._id.toString())?.activeCount || 0));

    const reqSkillsNorm = (Array.isArray(requiredSkills) ? requiredSkills : [])
        .map((s) => String(s).trim().toLowerCase())
        .filter(Boolean);

    const scored = candidates.map((person) => {
        const pid = person._id.toString();
        const wl = workloadMap.get(pid) || { activeCount: 0, estimatedHours: 0 };
        const effAvail = getEffectiveAvailability(person.availability);
        const reasons = [];

        let weightedSum = 0;
        let activeWeightTotal = 0;

        // 1. Skill Matching (40% when requiredSkills provided)
        let matchedSkills = [];
        if (reqSkillsNorm.length > 0) {
            const personSkills = (person.skills || []).map((s) => s.name.toLowerCase());
            matchedSkills = reqSkillsNorm.filter((rs) => personSkills.includes(rs));
            const skillScore = matchedSkills.length / reqSkillsNorm.length;
            weightedSum += skillScore * weights.skills;
            activeWeightTotal += weights.skills;
            if (matchedSkills.length > 0) {
                reasons.push(`Matches ${matchedSkills.length}/${reqSkillsNorm.length} required skills`);
            }
        }

        // 2. Workload / Capacity (25%)
        let workloadScore;
        if (wl.estimatedHours > 0 && person.weeklyCapacityHours) {
            const utilization = wl.estimatedHours / person.weeklyCapacityHours;
            workloadScore = Math.max(0, Math.min(1, 1 - utilization));
        } else {
            workloadScore = maxTasks > 0 ? Math.max(0, 1 - wl.activeCount / (maxTasks + 1)) : 1;
        }
        weightedSum += workloadScore * weights.workload;
        activeWeightTotal += weights.workload;
        if (wl.activeCount === 0) {
            reasons.push('No active tasks');
        } else if (workloadScore >= 0.6) {
            reasons.push('Lower current workload');
        }

        // 3. Availability (20%)
        const availScore = AVAILABILITY_SCORES[effAvail] ?? 0.5;
        weightedSum += availScore * weights.availability;
        activeWeightTotal += weights.availability;
        if (effAvail === 'Available') {
            reasons.push('Available for assignment');
        } else if (effAvail === 'On Leave') {
            reasons.push('Currently on leave');
        } else {
            reasons.push(`Status: ${effAvail}`);
        }

        // 4. Department Relevance (15% when departmentId provided)
        if (departmentId) {
            const matchesDept = person.department && person.department._id.toString() === departmentId.toString();
            const deptScore = matchesDept ? 1 : 0;
            weightedSum += deptScore * weights.department;
            activeWeightTotal += weights.department;
            if (matchesDept) {
                reasons.push('Relevant department');
            }
        }

        const normalizedScore = activeWeightTotal > 0 ? Math.round((weightedSum / activeWeightTotal) * 100) : 0;

        return {
            _id: person._id,
            name: person.name,
            email: person.email,
            avatarUrl: person.avatarUrl,
            department: person.department || null,
            designation: person.designation || null,
            skills: (person.skills || []).map((s) => s.name),
            availability: effAvail,
            activeTaskCount: wl.activeCount,
            score: normalizedScore,
            reasons
        };
    });

    scored.sort((a, b) => b.score - a.score || a.activeTaskCount - b.activeTaskCount);
    return scored;
}

module.exports = {
    recommendAssignees,
    DEFAULT_WEIGHTS
};
