import { MyRosterPage } from "@/components/roster/MyRosterPage";

export default function PersonalRosterRoute({ searchParams }: { searchParams: { cover?: string } }) {
  return <MyRosterPage showCover={searchParams.cover === "1"} />;
}
