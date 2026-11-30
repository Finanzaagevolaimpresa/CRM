'use server';
import { revalidatePath } from 'next/cache';
import { requirePermission } from './auth';
import { prisma } from './prisma';
import { assertTechnicalServerAction } from './technical-server-guards';
import { appointmentCommandSchema, calendarErrorMessage } from './personal-calendar-contract';
import { updateLocalCalendarAppointment } from './personal-calendar';
import { connectedCalendarAdapter } from './google-calendar-oauth';
import { leadVisibilityWhere } from './core-query-policy';

export async function updateLocalCalendarAppointmentAction(raw: unknown) {
  await assertTechnicalServerAction('local-calendar-actions:updateLocalCalendarAppointmentAction');
  const actor = await requirePermission('lead.write');
  try {
    const input = appointmentCommandSchema.parse(raw);
    const calendar = input.operation === 'BOOK' ? await prisma.personalCalendar.findFirst({ where: { id: input.calendarId,
      appointments: { some: { id: input.id, leadId: input.leadId, lead: { deletedAt: null, AND: [leadVisibilityWhere(actor)] } } } } }) : null;
    const provider = calendar?.mode === 'GOOGLE_READ_ONLY' ? await connectedCalendarAdapter(prisma, calendar.userId) : undefined;
    await updateLocalCalendarAppointment(prisma, actor, input, provider);
    for (const path of ['/calendars', '/dashboard', '/leads/work', '/leads/' + input.leadId]) revalidatePath(path);
    return { ok: true, message: input.operation === 'CANCEL' ? 'Appuntamento annullato nel CRM. La cronologia è conservata.' : 'Appuntamento aggiornato nel CRM.' };
  } catch (error) { return { ok: false, message: calendarErrorMessage(error) }; }
}
