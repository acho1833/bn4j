import { Effect } from "effect";
import { decodeGraph } from "../graph/model";
import { representativeQuery } from "../graph/model/fixture";
import { SampleWorkspace } from "./sample-workspace";

export default function Page() {
  return (
    <SampleWorkspace
      sample={Effect.runSync(decodeGraph(representativeQuery))}
    />
  );
}
