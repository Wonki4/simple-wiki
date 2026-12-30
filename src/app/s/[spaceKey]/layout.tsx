import { requireSpaceRole, listReadableSpaces } from "@/lib/access";
import { WikiShell } from "@/components/WikiShell";

type Params = Promise<{ spaceKey: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const { space } = await requireSpaceRole((await params).spaceKey, "viewer");
  return { title: { default: space.name, template: `%s · ${space.name}` } };
}

export default async function SpaceLayout({ children, params }: {
  children: React.ReactNode;
  params: Params;
}) {
  const { spaceKey } = await params;
  const { session, space } = await requireSpaceRole(spaceKey, "viewer");
  const spaces = await listReadableSpaces(session);
  return <WikiShell session={session} spaces={spaces} current={space}>{children}</WikiShell>;
}
