// "Call Peter and connect me": what Twilio is told once he presses 1. It only
// answers with instructions, and only dials for a link we signed (bridgeTwimlL).
import { bridgeTwimlL } from '../../../../lib/manager-tools-l';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(req) {
  const q = Object.fromEntries(new URL(req.url).searchParams);
  const form = await req.formData().catch(() => null);
  return new Response(bridgeTwimlL({ ...q, digits: form?.get('Digits') }), { headers: { 'Content-Type': 'text/xml' } });
}
