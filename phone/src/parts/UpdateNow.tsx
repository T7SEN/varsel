import { useState } from "react";
import { updateNow } from "../updates";
import { Button } from "./Button";
import { Card, Spinner } from "./Card";
import { Warning } from "./icons";

export function UpdateNow() {
  const [at, setAt] = useState<"ready" | "updating" | "failed">("ready");
  const update = async () => {
    setAt("updating");
    // A new version restarts the app.
    if (!(await updateNow())) setAt("failed");
  };
  const updating = at === "updating";
  return (
    <div className="grid gap-2.25">
      {at === "failed" && (
        <Card
          role="alert"
          look="warning"
          icon={<Warning />}
          title="The update couldn't be downloaded."
        >
          Check this phone's internet connection and try again.
        </Card>
      )}
      <Button onClick={() => void update()} disabled={updating} icon={updating && <Spinner />}>
        {updating ? "Updating" : "Update now"}
      </Button>
    </div>
  );
}
