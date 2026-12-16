# Redis caching in Nexus

Nexus uses the official `redis` npm package and a single optional client in `config/redis.js`. Set `REDIS_URL` as described in the [setup guide](README.md#optional-redis-cache).

## Cache-aside reads

1. Verify the JWT and load the current active user, role and organization from MongoDB. Enforce route permissions and workspace access before serving any result.
2. Read the user's key with `GET`. A hit returns the cached JSON. Workspace lists also check current membership and update times before reusing the populated profiles.
3. On a miss, fetch the data from MongoDB, store eligible responses with `SETEX` for **300 seconds**, and return the response. Cache hits do not extend the expiration.
4. If Redis is disabled, disconnected, slow or returns malformed JSON, serve the MongoDB result.

| Key prefix | API reads | What the page uses |
| --- | --- | --- |
| `dashboard` | `GET /api/team/overview` | Member, department, invitation and availability counts |
| `analytics` | `GET /api/tasks/workspace/:workspaceId`, `GET /api/team/workload` | Board tasks and admin-only workload reports |
| `workspaces` | `GET /api/workspaces` | Accessible workspaces with owners and members |
| `team` | `GET /api/team/members` | Filtered, sorted directory pages and active task counts |
| `calendar` | `GET /api/calendar/events` | Authorized events, task deadlines and holiday warnings |
| `holidays` | `GET /api/calendar/holidays`, `GET /api/calendar/holidays/check` | Public, regional and company holidays and date checks |

The dashboard and analytics pages calculate their task statistics in the browser. Both reuse the same cached workspace and task inputs. The existing holiday generator still memoizes country and region rules in memory.

## Keys and privacy

Keys start with `module:organization_id:user_name:user_id`. The IDs come from the authenticated MongoDB account. The User schema uses `name`, so `Jemil Patel` becomes `jemil-patel`. The stable user ID separates accounts with the same display name.

For example, a workspace list could use `workspaces:org123:jemil-patel:101`. A task list could use `analytics:org123:jemil-patel:101:workspaceId=456`. Each route specifies the filters that affect its response. The helper sorts and URL-encodes them, and hashes free-text search terms. Calendar entries also distinguish current role, department and accessible workspaces.

Redis holds organization data including directory names, work email addresses and board content. Limit Redis access to the application. Login, OTP, reset and invitation responses are never cached. Directory queries select only profile fields. Calendar responses containing private or personal appointments, leave or meeting links bypass storage. Logs identify the module or change without printing keys or payloads.

## Invalidation

After a successful MongoDB write, `services/cache.service.js` uses `SCAN` and `DEL` to remove the affected modules for the entire organization. This covers every username, filter and page. Member changes clear all six modules, including keys under an old name. Task changes refresh statistics, reports, directory counts and calendar deadlines. Holiday changes also refresh calendar warnings.

If invalidation fails, the running process retries an organization-wide cleanup before its next cache read for that organization. The guard against concurrent fills and the retry list are local to the Node process. A restart during an outage, a concurrent fill on another server or a direct database edit can leave data stale until the five-minute expiration.
