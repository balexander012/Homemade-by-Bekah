import { Check, Circle, Clock3, Flame } from "lucide-react";
import { timerTime, type Library, type Session } from "@/lib/domain";
import { Status } from "./ui";

export function BakeTimeline({ session, library, now }: { session: Session; library: Library; now: number }) {
  return <div className="bake-timeline-recipes">{session.recipes.map((progress) => {
    const recipe = library.versions.find(({ id }) => id === progress.versionId)?.document;
    if (!recipe) return null;
    const next = recipe.steps.find(({ id }) => !progress.completed.includes(id));
    return <section key={progress.versionId} aria-label={recipe.name}>
      <h3>{recipe.name}</h3>
      <ol className="bake-timeline">{recipe.steps.map((step) => {
        const done = progress.completed.includes(step.id);
        const current = !done && step.id === next?.id;
        const timer = session.timers.filter(({ cancelled, versionId, stepId }) =>
          !cancelled && versionId === progress.versionId && stepId === step.id)
          .sort((a, b) => a.deadline - b.deadline)[0];
        const Icon = done ? Check : timer ? Clock3 : step.kind === "Oven" ? Flame : Circle;
        return <li key={step.id} data-state={done ? "done" : current ? "current" : "next"}>
          <Icon size={18} aria-hidden="true" />
          <span><strong>{step.kind === "Work" ? "Prep" : step.kind === "Oven" ? "Bake" : step.kind}</strong>
            <small>{step.instruction}</small></span>
          {done ? <span className="muted">Done</span> : timer ? <span className="timeline-clock">
            <strong>{timer.deadline > now ? timerTime(timer.deadline - now) : "Timer ready"}</strong>
            {timer.deadline > now && <small>{timer.label}</small>}
          </span> : current ? <Status>Next step</Status> : step.minutes != null ? <span className="muted">{step.minutes} min</span> : null}
        </li>;
      })}</ol>
    </section>;
  })}</div>;
}
