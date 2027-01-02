import { BlackboardThreadScreen } from "../../../../../../features/blackboard/screens/BlackboardThreadScreen";

export default async function BlackboardThreadPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <BlackboardThreadScreen id={id} />;
}
