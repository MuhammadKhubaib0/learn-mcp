// PlanCard (step 20): the company's plan, and this month's tool calls.
//
// Display only, on purpose: no payment and no upgrade button in here. An upgrade
// starts in the chat (upgrade_plan) and is paid for on Stripe's own page.
import { Heading, KpiCards, Screen, mount } from "../shared/library";

// The fields of get_my_plan's outputSchema this screen uses (src/server.ts).
interface Plan {
  plan_name: string;
  used: number;
  monthly_calls: number;
  left: number;
  resets_at: string;
}

const count = (n: number) => n.toLocaleString("en-US");

function PlanCard({ plan }: { plan: Plan }) {
  const resets = new Date(plan.resets_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
  return (
    <section aria-label="Plan and usage">
      <Heading title={`${plan.plan_name} plan`} note={`Your company's tool calls this month. The count starts again on ${resets}, 00:00 UTC.`} />
      <KpiCards
        items={[
          { label: "Used", value: count(plan.used) },
          { label: "Left", value: count(plan.left) },
          { label: "Monthly limit", value: count(plan.monthly_calls) },
        ]}
      />
      {plan.left === 0 && <p role="status">No calls left until then.</p>}
    </section>
  );
}

mount(<Screen<Plan> name="StockroomPlanCard" loading="Loading the plan…">{(plan) => <PlanCard plan={plan} />}</Screen>);
