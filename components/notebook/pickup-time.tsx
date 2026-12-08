import { zone } from "@/lib/domain";

const easternPickupTime = new Intl.DateTimeFormat("en-US", {
  timeZone: zone, hour: "numeric", minute: "2-digit", hour12: true,
});

export function PickupTime({ dateTime, id }: { dateTime: string; id?: string }) {
  const parts = easternPickupTime.formatToParts(new Date(dateTime));
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return <time id={id} dateTime={dateTime} className="nb-pickup-time">
    {get("hour")}:{get("minute")} <small>{get("dayPeriod")}</small>
  </time>;
}
