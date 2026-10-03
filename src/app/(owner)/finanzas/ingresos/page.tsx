import { redirect } from 'next/navigation';

/**
 * The OWNER's other income left the active flow (0038). Old links land on the
 * movements list filtered to the client's payments, which is what is left.
 */
export default function IncomePage() {
  redirect('/finanzas/gastos?tipo=INCOME');
}
