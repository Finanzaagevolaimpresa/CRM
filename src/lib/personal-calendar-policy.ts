import type { PermissionSession } from './permission-evaluator';
import { recordUpdatePermission } from './record-update-context';
import { isTechnicalAccount } from './technical-confidentiality';

type CalendarActor = PermissionSession & { userId: string };

/** Personal agenda access is independent from commercial record permissions. */
export function canUsePersonalCalendar(actor: PermissionSession): boolean {
  return actor.active === true && ['admin', 'direzione', 'commerciale', 'consulente', 'backoffice',
    'amministrazione', 'revisore', 'collaboratore_limitato'].includes(actor.role);
}

/** Explicit, named rollout. Absent configuration does not extend the pilot. */
export function calendarReadOnlyUserIds(value: string | undefined): readonly string[] | null {
  if (value === undefined || value === '') return [];
  try {
    const ids: unknown = JSON.parse(value);
    return Array.isArray(ids) && ids.length <= 500 && ids.every(id => typeof id === 'string' && calendarUserId(id) === id)
      && new Set(ids).size === ids.length ? ids : null;
  } catch { return null; }
}

export function calendarReadOnlyAllowed(actor: CalendarActor, ids: readonly string[] = []): boolean {
  return canUsePersonalCalendar(actor) && calendarUserId(actor.userId) !== null && ids.includes(actor.userId);
}

/** One stable CRM identity, never a display name, role-wide grant or CSV list. */
export function calendarUserId(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) ? value : null;
}

export function calendarPilotAllowed(actor: CalendarActor, pilotUserId: string | null | undefined): boolean {
  return calendarUserId(pilotUserId ?? undefined) === actor.userId
    && actor.role === 'commerciale' && !isTechnicalAccount(actor)
    && recordUpdatePermission(actor, 'lead.read');
}

/** All-referent consultation grants availability only, never Google details. */
export function canReadOwnGoogleAgenda(actor: CalendarActor, selectedUserId: string,
  pilotUserId: string | null | undefined, readOnlyUserIds: readonly string[] = []): boolean {
  return selectedUserId === actor.userId && (actor.userId === pilotUserId
    ? calendarPilotAllowed(actor, pilotUserId) : calendarReadOnlyAllowed(actor, readOnlyUserIds));
}

/** Calendar consultation does not grant access to another person's lead data. */
export function canViewAllCalendars(actor: CalendarActor,
  environment: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return !isTechnicalAccount(actor) && recordUpdatePermission(actor, 'lead.read')
    && (actor.role === 'admin' || (actor.role === 'commerciale'
      && calendarUserId(environment.CALENDAR_SETTER_USER_ID) === actor.userId));
}
