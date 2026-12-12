import { useDueDecisionPin } from "../lib/dueDecisionPin";
import { t } from "../lib/i18n";
export function DueDecisionPreference() {
  const [pinned, setPinned] = useDueDecisionPin();
  return (
    <label>
      <input
        type="checkbox"
        checked={pinned}
        onChange={(event) => setPinned(event.target.checked)}
      />
      {t("decisions.pin_due")}
    </label>
  );
}
