"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Switch } from "./notebook/primitives";
import { Button, message } from "./ui";

const key = process.env.NEXT_PUBLIC_BAKERY_VAPID_KEY;

export function BakeryAlerts({ client, compact = false }: { client: SupabaseClient; compact?: boolean }) {
  const [subscribed, setSubscribed] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preferences, setPreferences] = useState<string[] | null>(null);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!key || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
    setEnabled(true);
    void navigator.serviceWorker.getRegistration().then(async (registration) => {
      const state = await registration?.pushManager.getSubscription();
      setSubscribed(Boolean(state && localStorage.getItem("bekah-order-alerts") === state.endpoint));
    }).catch(() => {});
  }, []);

  useEffect(() => {
    if (!key) return;
    let active = true;
    void client.auth.getSession().then(async ({ data }) => {
      if (!data.session) return;
      const response = await fetch("/api/bakery/push", { cache: "no-store",
        headers: { Authorization: "Bearer " + data.session.access_token } });
      if (!response.ok || !active) return;
      const result = await response.json();
      if (active && Array.isArray(result.preferences)) setPreferences(result.preferences);
    }).catch(() => {});
    return () => { active = false; };
  }, [client]);

  async function updatePreferences(events: string[]) {
    setBusy(true); setNotice("");
    try {
      const { data } = await client.auth.getSession();
      if (!data.session) throw new Error("Sign in to update order alerts.");
      const response = await fetch("/api/bakery/push", { method: "POST", headers: {
        Authorization: "Bearer " + data.session.access_token, "Content-Type": "application/json",
      }, body: JSON.stringify({ action: "preferences", events }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Alert preferences could not be saved.");
      setPreferences(result.preferences);
      setNotice("Alert preferences saved.");
    } catch (error) { setNotice(message(error)); }
    finally { setBusy(false); }
  }

  async function change() {
    setBusy(true); setNotice("");
    let created: PushSubscription | null = null;
    try {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration?.active) throw new Error("Add the kitchen to your Home Screen, then open it from there.");
      let subscription = await registration.pushManager.getSubscription();
      if (!subscribed && !subscription) {
        if (await Notification.requestPermission() !== "granted") throw new Error("Allow notifications in your device settings to receive order alerts.");
        const decoded = atob(key!.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(key!.length / 4) * 4, "="));
        created = subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true, applicationServerKey: Uint8Array.from(decoded, (character) => character.charCodeAt(0)),
        });
      }
      if (!subscription) { setSubscribed(false); return; }
      const { data } = await client.auth.getSession();
      if (!data.session) throw new Error("Sign in to update order alerts.");
      const response = await fetch("/api/bakery/push", { method: "POST", headers: {
        Authorization: "Bearer " + data.session.access_token, "Content-Type": "application/json",
      }, body: JSON.stringify({ action: subscribed ? "disable" : "enable", subscription: subscription.toJSON() }) });
      if (!response.ok) throw new Error((await response.json()).error ?? "Order alerts could not be updated.");
      if (subscribed) {
        localStorage.removeItem("bekah-order-alerts");
        await subscription.unsubscribe();
      } else localStorage.setItem("bekah-order-alerts", subscription.endpoint);
      setSubscribed(!subscribed);
      setNotice(subscribed ? "Order alerts are off on this device." : "Order alerts are on for this device.");
    } catch (error) {
      if (created) await created.unsubscribe().catch(() => {});
      setNotice(message(error));
    } finally { setBusy(false); }
  }

  if (compact) return <>
    <div className="nb-setting-row"><span><strong>New orders</strong><small>{enabled ? "Push alerts on this device" : "Push alerts require a supported, configured device"}</small></span>
      <Switch label="New order alerts" checked={subscribed} disabled={!enabled || busy} onChange={() => void change()} /></div>
    {notice && <p role="status" className="nb-setting-row">{notice}</p>}
  </>;
  if (!key) return <p className="muted">Owner order alerts are unavailable.</p>;
  return <div className="stack">{enabled ? <div className="line">
    <p>Order alerts {subscribed ? "on" : "off"} for this device</p>
    <Button tone="secondary" disabled={busy} onClick={() => void change()}>
      {subscribed ? "Turn off order alerts" : "Turn on order alerts"}
    </Button></div> : <p>Add the kitchen to your Home Screen and open it there to get order alerts on iPhone or iPad.</p>}
    {preferences && <details><summary>Choose order alerts</summary>
      <form className="stack" onSubmit={(event) => {
        event.preventDefault();
        void updatePreferences(new FormData(event.currentTarget).getAll("event").map(String));
      }}>
        {[["paid", "New paid order"], ["pickup_changed", "Pickup time changed"], ["canceled", "Pickup canceled"]].map(([value, label]) =>
          <label key={value} className="line"><input name="event" value={value} type="checkbox" defaultChecked={preferences.includes(value)} />{label}</label>)}
        <div><Button type="submit" tone="secondary" disabled={busy}>Save alert preferences</Button></div>
      </form>
    </details>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
