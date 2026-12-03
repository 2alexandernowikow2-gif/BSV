import { redirect } from 'next/navigation';
import { currentAccount } from '@/lib/server';
import Availability from '@/components/Availability';

export const dynamic = 'force-dynamic';
export default async function AvailabilityPage({ searchParams }: { searchParams: Promise<{ demo?: string; demoRole?: string; demoMemberId?: string }> }) {
  const query = await searchParams;
  const demo = query.demo === '1';
  if (!demo && !await currentAccount()) redirect('/?access=denied');
  return <Availability demo={demo} demoRole={query.demoRole} demoMemberId={query.demoMemberId} />;
}