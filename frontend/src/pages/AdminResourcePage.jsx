import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { apiRequest } from "../api/client.js";
import PickupMapPicker, { addressAt } from "../components/PickupMapPicker.jsx";
import MultiSearchSelect from "../components/MultiSearchSelect.jsx";
import SearchSelect from "../components/SearchSelect.jsx";
import OutingSummary from "../components/OutingSummary.jsx";

const configs = {
  employees: {
    title: "Employees", singular: "employee", endpoint: "/employees/", action: "Deactivate", past: "deactivated",
    fields: [
      { name: "employee_id", label: "Employee ID", required: true },
      { name: "first_name", label: "First name", required: true }, { name: "last_name", label: "Last name", required: true },
      { name: "email", label: "Company email", type: "email", required: true },
      { name: "department", label: "Department" }, { name: "phone", label: "Phone" },
      { name: "is_active", label: "Active employee", type: "checkbox", defaultValue: true },
      { name: "is_admin", label: "Admin access (can open the admin panel)", type: "checkbox", defaultValue: false },
    ],
    columns: [{ key: "employee_id", label: "EMPLOYEE ID" }, { key: "name", label: "NAME" }, { key: "department", label: "DEPARTMENT" }, { key: "email", label: "EMAIL" }, { key: "is_admin", label: "ADMIN", type: "boolean" }, { key: "is_active", label: "STATUS", type: "active" }],
    map: (item) => ({ ...item, name: [item.first_name, item.last_name].filter(Boolean).join(" ") || item.username }),
  },
  vehicles: {
    title: "Cars", singular: "car", endpoint: "/vehicles/", action: "Deactivate", past: "deactivated",
    fields: [
      { name: "name", label: "Car name", required: true },
      { name: "plate_number", label: "Car number", placeholder: "e.g. TS 09 AB 1234 (optional)" },
      { name: "seat_capacity", label: "Seats", type: "seats", defaultValue: 5 },
      { name: "photo", label: "Car photo (optional)", type: "photo", full: true },
    ],
    columns: [{ key: "photo", label: "PHOTO", type: "photo" }, { key: "name", label: "CAR NAME" }, { key: "plate_number", label: "CAR NUMBER" }, { key: "seat_capacity", label: "SEATS", type: "seats" }, { key: "is_active", label: "STATUS", type: "active" }],
    map: (item) => item,
  },
  outings: {
    title: "Outings", singular: "outing", endpoint: "/outings/", action: "Delete outing", past: "deleted",
    fields: [
      { name: "name", label: "Outing name", required: true }, { name: "date", label: "Outing date", type: "date", required: true },
      { name: "destination", label: "Destination", type: "place", full: true, latName: "destination_latitude", lngName: "destination_longitude" },
      { name: "destination_latitude", type: "coord", hidden: true }, { name: "destination_longitude", type: "coord", hidden: true },
      { name: "attendees", label: "Who is coming?", type: "attendees", full: true, defaultValue: [] },
      { name: "cars", type: "cars", hidden: true, defaultValue: [] }, // cars chosen for the outing (set in "Put people in cars")
    ],
    columns: [{ key: "name", label: "OUTING" }, { key: "date", label: "DATE" }, { key: "destination", label: "DESTINATION" }, { key: "attendees", label: "COMING", type: "count" }, { key: "status", label: "STATUS", type: "status" }],
    map: (item) => item,
  },
};

function toInputValue(field, value) {
  if (field.type === "datetime-local" && value) {
    const date = new Date(value);
    const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  }
  if (field.type === "checkbox") return Boolean(value);
  if (field.type === "attendees" || field.type === "cars") return Array.isArray(value) ? value : [];
  return value ?? field.defaultValue ?? "";
}

// Destination: a name, a pin from the free map, or latitude/longitude typed in when the map can't find the place.
function PlaceField({ field, values, setValues }) {
  const [picking, setPicking] = useState(false);
  const lat = values[field.latName] ?? "";
  const lng = values[field.lngName] ?? "";
  const [showCoords, setShowCoords] = useState(lat !== "" || lng !== "");
  const [lookup, setLookup] = useState(null); // { state: "busy" | "found" | "none", name }
  const typedCoords = useRef(false); // true when the numbers were typed, not set from the map
  const autoName = useRef(""); // the name we filled in last, so we may replace it but never the admin's own
  const set = (patch) => setValues((current) => ({ ...current, ...patch }));
  const validLat = lat !== "" && Number.isFinite(Number(lat)) && Math.abs(Number(lat)) <= 90;
  const validLng = lng !== "" && Number.isFinite(Number(lng)) && Math.abs(Number(lng)) <= 180;
  const hasPoint = validLat && validLng;
  const halfFilled = (lat === "") !== (lng === "");
  const badNumber = (lat !== "" && !validLat) || (lng !== "" && !validLng);
  // Pasting "17.4435, 78.3772" (as Google Maps copies it) into either box fills both.
  const pasteBoth = (event) => {
    const match = event.clipboardData.getData("text").match(/(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/);
    if (match) { event.preventDefault(); typedCoords.current = true; set({ [field.latName]: match[1], [field.lngName]: match[2] }); }
  };
  const typeCoord = (name) => (event) => { typedCoords.current = true; set({ [name]: event.target.value.trim() }); };

  // Typed latitude/longitude: look up the place there and use its name as the destination.
  useEffect(() => {
    if (!typedCoords.current || !hasPoint) { setLookup(null); return undefined; }
    let cancelled = false;
    setLookup({ state: "busy" });
    const timer = window.setTimeout(async () => {
      let name = "";
      try { name = (await addressAt([Number(lat), Number(lng)])) || ""; } catch { /* no name found */ }
      if (cancelled) return;
      if (!name) { setLookup({ state: "none" }); return; }
      setValues((current) => {
        const existing = (current[field.name] || "").trim();
        if (existing && existing !== autoName.current) return current; // keep a name the admin typed
        autoName.current = name;
        return { ...current, [field.name]: name };
      });
      setLookup({ state: "found", name });
    }, 700);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [lat, lng]); // eslint-disable-line react-hooks/exhaustive-deps
  const currentName = (values[field.name] || "").trim();
  return <div className="resource-field field-full place-field">
    <span>{field.label}</span>
    <div className="place-row">
      <input value={values[field.name] ?? ""} placeholder="Place name, e.g. Leonia Resort, Shamirpet"
        onChange={(event) => set({ [field.name]: event.target.value })} />
      <button type="button" className="place-map-button" onClick={() => setPicking(true)}>{hasPoint ? "📍 Change on map" : "📍 Pick on map"}</button>
    </div>
    {!showCoords && !hasPoint ? <button type="button" className="place-coords-toggle" onClick={() => setShowCoords(true)}>Can't find it on the map? Enter latitude &amp; longitude (optional)</button> : <>
    <div className="place-coords">
      <label><small>Latitude (optional)</small><input inputMode="decimal" value={lat} placeholder="17.4435" onPaste={pasteBoth}
        onChange={typeCoord(field.latName)} /></label>
      <label><small>Longitude (optional)</small><input inputMode="decimal" value={lng} placeholder="78.3772" onPaste={pasteBoth}
        onChange={typeCoord(field.lngName)} /></label>
      {(lat !== "" || lng !== "") && <button type="button" className="place-clear" onClick={() => set({ [field.latName]: "", [field.lngName]: "" })}>Clear</button>}
    </div>
    {badNumber ? <p className="place-note place-error">These numbers don't look right, so no map point will be saved. The outing still saves.</p>
      : halfFilled ? <p className="place-note place-error">Only one number is filled, so no map point will be saved. The outing still saves.</p>
      : hasPoint && lookup?.state === "busy" ? <p className="place-note">Finding the place at these numbers…</p>
      : hasPoint && lookup?.state === "found" && lookup.name !== currentName ? <p className="place-note">Place here: <b>{lookup.name}</b> ·{" "}
        <button type="button" className="place-use-name" onClick={() => { autoName.current = lookup.name; set({ [field.name]: lookup.name }); }}>Use this name</button></p>
      : hasPoint && lookup?.state === "none" ? <p className="place-note">Location set, but the free map has no name here. Type the destination name above · <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noreferrer">check it in Google Maps</a></p>
      : hasPoint ? <p className="place-note">Location set · <a href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noreferrer">check it in Google Maps</a></p>
      : <p className="place-note">Optional. Copy the numbers from Google Maps (like 17.4435, 78.3772) and paste them into Latitude.</p>}
    </>}
    {picking && <PickupMapPicker title="Pick the destination" pinHint="Tap the map to drop the destination pin"
      addressLabel="Destination name shown to everyone" addressPlaceholder="Resort, venue or landmark"
      initial={hasPoint ? { latitude: lat, longitude: lng, address: values[field.name] || "" } : null}
      onClose={() => setPicking(false)}
      onPick={(picked) => {
        setPicking(false);
        typedCoords.current = false; setLookup(null);
        if (!picked) { set({ [field.latName]: "", [field.lngName]: "" }); return; }
        set({ [field.latName]: String(picked.latitude), [field.lngName]: String(picked.longitude), ...(picked.address ? { [field.name]: picked.address } : {}) });
      }} />}
  </div>;
}

const personName = (employee) => [employee.first_name, employee.last_name].filter(Boolean).join(" ") || employee.username || employee.employee_id;

// Tick the employees going on this outing; only they are offered when putting people in cars.
const EMPTY_SEATING = { vehicles: [], ovByVehicle: new Map(), drivers: new Map(), passengers: new Map(), otherDrivers: new Map() };
const sameSeat = (a, b) => (a?.role || null) === (b?.role || null) && (a?.vehicleId || null) === (b?.vehicleId || null);
// What the server has now for one person: driving a car, riding in one, or nothing.
const currentSeat = (seating, id) => (seating.drivers.has(id) ? { role: "driver", vehicleId: seating.drivers.get(id) }
  : seating.passengers.has(id) ? { role: "passenger", vehicleId: seating.passengers.get(id).vehicleId } : null);

// Tick the employees going on this outing, then put each of them in a car (as driver or passenger) right below.
function AttendeesField({ field, values, setValues, employees, editing, seating = EMPTY_SEATING, plan = new Map(), setPlan }) {
  const [query, setQuery] = useState("");
  const vehicleById = new Map(seating.vehicles.map((vehicle) => [vehicle.id, vehicle]));
  const seatOf = (id) => plan.get(id) || null;
  const chosen = new Set((values[field.name] || []).map(Number));
  // Anyone driving or riding stays ticked; set them to "Not in a car" first.
  if (chosen.size) plan.forEach((seat, id) => { if (seat) chosen.add(id); });
  const people = employees.filter((employee) => employee.is_active || chosen.has(employee.id))
    .sort((a, b) => personName(a).localeCompare(personName(b)));
  const text = query.trim().toLowerCase();
  const shown = text ? people.filter((employee) => [personName(employee), employee.employee_id, employee.department].join(" ").toLowerCase().includes(text)) : people;
  const update = (next) => setValues((current) => ({ ...current, [field.name]: [...next] }));
  // Unticking someone in a car also takes them out of the car (applied on Save).
  const toggle = (id) => {
    const next = new Set(chosen);
    if (next.has(id)) { next.delete(id); if (seatOf(id)) setPlan((before) => new Map(before).set(id, null)); } else next.add(id);
    update(next);
  };
  const seatLabel = (seat) => `${seat.role === "driver" ? "Captain of" : "In"} ${vehicleById.get(seat.vehicleId)?.name || "a car"}`;

  // Planned driver and passenger count for every car.
  const driverOf = new Map([...(seating.otherDrivers || new Map())].map(([vehicleId]) => [vehicleId, null]));
  const riders = new Map(seating.vehicles.map((vehicle) => [vehicle.id, 0]));
  plan.forEach((seat, id) => {
    if (seat?.role === "driver") driverOf.set(seat.vehicleId, id);
    if (seat?.role === "passenger") riders.set(seat.vehicleId, (riders.get(seat.vehicleId) || 0) + 1);
  });
  const peopleIn = (vehicleId) => (driverOf.has(vehicleId) ? 1 : 0) + (riders.get(vehicleId) || 0);
  const goingPeople = people.filter((employee) => chosen.has(employee.id));
  const changed = (id) => !sameSeat(currentSeat(seating, id), seatOf(id));
  const changes = goingPeople.filter((employee) => changed(employee.id)).length;
  const needDriver = seating.vehicles.filter((vehicle) => (riders.get(vehicle.id) || 0) > 0 && !driverOf.has(vehicle.id));
  // Cars ticked as going. A car with anyone in it always counts as going.
  // Cars ticked for this outing are saved with it (values.cars).
  const pickedCars = new Set((values.cars || []).map(Number));
  const setPickedCars = (change) => setValues((current) => ({ ...current, cars: [...change(new Set((current.cars || []).map(Number)))] }));
  const [openCar, setOpenCar] = useState(null); // the car whose captain and passengers are being picked
  const carGoing = (vehicleId) => pickedCars.has(vehicleId) || peopleIn(vehicleId) > 0;
  const goingCars = seating.vehicles.filter((vehicle) => carGoing(vehicle.id));
  const toggleCar = (vehicleId) => {
    if (carGoing(vehicleId)) {
      setPlan((before) => { const map = new Map(before); map.forEach((seat, id) => { if (seat?.vehicleId === vehicleId) map.set(id, null); }); return map; });
      setPickedCars((before) => { const next = new Set(before); next.delete(vehicleId); return next; });
    } else setPickedCars((before) => new Set(before).add(vehicleId));
  };
  const unseated = goingPeople.filter((employee) => !seatOf(employee.id)).length;
  const choose = (id, value) => setPlan((before) => {
    const next = new Map(before);
    next.set(id, value ? { role: value[0] === "d" ? "driver" : "passenger", vehicleId: Number(value.slice(2)) } : null);
    return next;
  });

  return <div className="resource-field field-full attendees-field">
    <span>{field.label} <em className="attendees-count">{chosen.size} of {people.length} coming</em></span>
    <p className="place-note">Tick everyone going, then choose below who is captain of which car and who rides in it. Unticking someone also takes them out of their car.</p>
    <div className="attendees-tools">
      <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by name, ID or department"
        onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }} />
      <button type="button" onClick={() => update(new Set([...chosen, ...shown.map((employee) => employee.id)]))}>{text ? "Tick shown" : "Tick all"}</button>
      <button type="button" onClick={() => {
        // Clear: untick everyone (shown), and take them out of their cars too.
        const gone = new Set(shown.map((employee) => employee.id).filter((id) => chosen.has(id)));
        setPlan((before) => { const next = new Map(before); gone.forEach((id) => { if (next.get(id)) next.set(id, null); }); return next; });
        update([...chosen].filter((id) => !gone.has(id)));
      }} disabled={!chosen.size}>{text ? "Untick shown" : "Clear"}</button>
    </div>
    <ul className="attendees-list">
      {shown.map((employee) => { const seat = seatOf(employee.id); return <li key={employee.id}><label className={`${chosen.has(employee.id) ? "is-coming" : ""}${seat ? " is-seated" : ""}`}
        title={seat ? `${seatLabel(seat)}. Untick to take them out of the car and the outing.` : undefined}>
        <input type="checkbox" checked={chosen.has(employee.id)} onChange={() => toggle(employee.id)} />
        <b>{personName(employee)}</b><small>{[employee.employee_id, employee.department].filter(Boolean).join(" · ")}</small>
        {seat && <i className="seat-tag">{seatLabel(seat)}</i>}
      </label></li>; })}
      {!shown.length && <li className="attendees-empty">{people.length ? "No one matches your search." : "No employees yet. Add employees first."}</li>}
    </ul>

    <div className="seat-plan">
      <div className="seat-plan-head"><strong>Put people in cars</strong>
</div>
      {!seating.vehicles.length ? <p className="place-note">No cars yet. <a href="/admin/vehicles">Add cars</a> first.</p>
        : !goingPeople.length ? <p className="place-note">Tick who is coming above, and they will appear here.</p>
        : <>
          {/* 1. Tick the cars that are going. */}
          <p className="seat-step">1. Which cars are going? <em>{goingCars.length} of {seating.vehicles.length}</em></p>
          <ul className="attendees-list car-pick">{seating.vehicles.map((vehicle) => {
            const going = carGoing(vehicle.id);
            return <li key={vehicle.id}><label className={going ? "is-coming" : ""}
              title={going && peopleIn(vehicle.id) ? "Unticking takes everyone out of this car" : undefined}>
              <input type="checkbox" checked={going} onChange={() => toggleCar(vehicle.id)} />
              <b>🚐 {vehicle.name}</b><small>{[vehicle.plate_number, `${vehicle.seats} seats`].filter(Boolean).join(" · ")}</small>
              {going && <i className={`seat-tag${peopleIn(vehicle.id) >= vehicle.seats ? " is-full" : ""}`}>{peopleIn(vehicle.id)}/{vehicle.seats}</i>}
            </label></li>;
          })}</ul>

          {/* 2. For each car: its captain and its passengers, picked from who is coming. */}
          {goingCars.length > 0 && <p className="seat-step">2. Captain and passengers {unseated > 0 && <em>{unseated} coming {unseated === 1 ? "person is" : "people are"} not in a car yet</em>}</p>}
          {goingCars.length > 0 && <ul className="car-names">{goingCars.map((car) => {
            const captainId = driverOf.get(car.id);
            const captain = captainId ? employees.find((employee) => employee.id === captainId) : null;
            return <li key={car.id}><button type="button" onClick={() => setOpenCar((current) => current === car.id ? null : car.id)}
              className={`${openCar === car.id ? "is-open" : ""}${peopleIn(car.id) && !driverOf.has(car.id) ? " is-warn" : ""}`}>
              <b>🚐 {car.name}</b><small>{captain ? personName(captain) : driverOf.has(car.id) ? "Captain set" : "No captain"}</small>
              <i className={peopleIn(car.id) >= car.seats ? "is-full" : ""}>{peopleIn(car.id)}/{car.seats}</i></button></li>;
          })}</ul>}
          <div className="car-panels">{goingCars.filter((car) => car.id === openCar).map((car) => {
            const captainId = driverOf.get(car.id);
            const riderIds = goingPeople.filter((employee) => { const seat = seatOf(employee.id); return seat?.role === "passenger" && seat.vehicleId === car.id; }).map((employee) => employee.id);
            const full = peopleIn(car.id) >= car.seats;
            return <div key={car.id} className={`car-panel${riderIds.length && !driverOf.has(car.id) ? " is-warn" : ""}`}>
              <div className="car-panel-head"><strong>🚐 {car.name}</strong><em className={full ? "is-full" : ""}>{peopleIn(car.id)}/{car.seats} seats</em>
                <button type="button" className="car-panel-close" onClick={() => setOpenCar(null)} aria-label="Close">×</button></div>
              <div className="car-panel-fields">
                <label>Captain
                  <SearchSelect value={captainId ? String(captainId) : ""} ariaLabel={`Captain of ${car.name}`} placeholder={driverOf.has(car.id) ? "Captain set" : "Choose captain"}
                    onChange={(next) => setPlan((before) => {
                      const map = new Map(before);
                      if (captainId) map.set(captainId, null);
                      if (next) map.set(Number(next), { role: "driver", vehicleId: car.id });
                      return map;
                    })}
                    options={[{ value: "", label: "No captain" }, ...goingPeople
                      .filter((employee) => { const seat = seatOf(employee.id); return !(seat?.role === "driver" && seat.vehicleId !== car.id); })
                      .map((employee) => { const seat = seatOf(employee.id); return { value: String(employee.id), label: personName(employee), hint: seat && seat.vehicleId !== car.id ? seatLabel(seat) : seat?.role === "passenger" ? "In this car" : "" }; })]} />
                </label>
                <label>Passengers
                  <MultiSearchSelect value={riderIds.map(String)} ariaLabel={`Passengers in ${car.name}`} placeholder="Choose passengers"
                    summary={riderIds.length ? `${riderIds.length} passenger${riderIds.length === 1 ? "" : "s"}` : undefined}
                    onChange={(next) => {
                      const nextIds = new Set(next.map(Number));
                      setPlan((before) => {
                        const map = new Map(before);
                        riderIds.filter((id) => !nextIds.has(id)).forEach((id) => map.set(id, null));
                        nextIds.forEach((id) => { if (!riderIds.includes(id)) map.set(id, { role: "passenger", vehicleId: car.id }); });
                        return map;
                      });
                    }}
                    options={goingPeople.filter((employee) => { const seat = seatOf(employee.id); return employee.id !== captainId && seat?.role !== "driver"; })
                      .map((employee) => { const seat = seatOf(employee.id); const here = seat?.vehicleId === car.id;
                        return { value: String(employee.id), label: personName(employee), hint: seat && !here ? `${seatLabel(seat)} · moves here` : employee.employee_id, disabled: full && !here }; })} />
                </label>
              </div>
              {riderIds.length > 0 && <ul className="car-riders">{riderIds.map((id) => <li key={id} className={changed(id) ? "is-changed" : ""}>
                {personName(employees.find((employee) => employee.id === id) || {})}
                <button type="button" onClick={() => choose(id, "")} aria-label="Remove from car">×</button></li>)}</ul>}
            </div>;
          })}</div>
        </>}
      {needDriver.length > 0 && <p className="place-note place-error">{needDriver.map((vehicle) => vehicle.name).join(", ")} {needDriver.length === 1 ? "has" : "have"} passengers but no captain. Choose a captain.</p>}
      {changes > 0 && <p className="place-note seat-unsaved">{changes} change{changes === 1 ? "" : "s"} to cars. Press Save changes to apply.</p>}
    </div>
  </div>;
}

// Shrink a picked photo in the browser (max 800 px, JPEG) so it can be saved with the car.
function shrinkPhoto(file) {
  return new Promise((resolve, reject) => {
    // Any image the browser can open (JPG, PNG, WEBP, GIF, BMP, AVIF, HEIC where supported); saved as a small JPEG.
    if (file.type && !file.type.startsWith("image/")) { reject(new Error("This file is not a photo. Choose an image file.")); return; }
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, 800 / Math.max(image.width, image.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(image.width * scale);
      canvas.height = Math.round(image.height * scale);
      const context = canvas.getContext("2d");
      context.fillStyle = "#fff"; context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.75));
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(/\.(heic|heif)$/i.test(file.name)
        ? "This browser can't open iPhone HEIC photos. Pick it from the iPhone itself, or save it as JPG first."
        : "This photo could not be opened. Try another one."));
    };
    image.src = url;
  });
}

// Seats include the captain: 5 seats = 1 captain + 4 passengers.
function SeatsField({ field, values, setValues }) {
  const seats = Number(values[field.name]) || 5;
  return <label className="resource-field seats-field"><span>{field.label}</span>
    <select value={seats} onChange={(event) => setValues((current) => ({ ...current, [field.name]: Number(event.target.value) }))}>
      {Array.from({ length: 19 }, (_, index) => index + 2).map((count) => <option key={count} value={count}>{count} seats · 1 captain + {count - 1} passenger{count - 1 === 1 ? "" : "s"}</option>)}
    </select>
    <small className="seats-note">The captain counts as one seat.</small></label>;
}

function PhotoField({ field, values, setValues }) {
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const value = values[field.name] || "";
  async function pick(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setProblem(""); setBusy(true);
    try { const photo = await shrinkPhoto(file); setValues((current) => ({ ...current, [field.name]: photo })); }
    catch (pickError) { setProblem(pickError.message); }
    finally { setBusy(false); }
  }
  return <div className="resource-field field-full photo-field">
    <span>{field.label}</span>
    <div className="photo-row">
      <div className={`photo-preview${value ? "" : " is-empty"}`}>{value ? <img src={value} alt="Car" /> : <span>🚗</span>}</div>
      <div className="photo-actions">
        <label className="photo-pick">{busy ? "Preparing…" : value ? "Change photo" : "Choose photo"}
          <input type="file" accept="image/*,.heic,.heif" onChange={pick} disabled={busy} /></label>
        {value && <button type="button" className="place-clear" onClick={() => setValues((current) => ({ ...current, [field.name]: "" }))}>Remove photo</button>}
        <small>Any photo: JPG, PNG, WEBP, GIF, HEIC… It is made smaller before saving.</small>
        {problem && <small className="place-error">{problem}</small>}
      </div>
    </div>
  </div>;
}

function displayValue(item, column) {
  const value = item[column.key];
  if (column.type === "photo") return value ? <img className="table-photo" src={value} alt="" /> : <span className="table-photo is-empty">🚗</span>;
  if (column.type === "seats") return value ? `${value} (1 captain + ${value - 1})` : "—";
  if (column.type === "count") return Array.isArray(value) && value.length ? value.length : "—";
  if (column.type === "boolean") return value ? "Yes" : "No";
  if (column.type === "active") return <span className={`admin-status ${value ? "admin-status-active" : "admin-status-inactive"}`}>{value ? "Active" : "Inactive"}</span>;
  if (column.type === "status") return <span className={`admin-status admin-status-${value}`}>{value?.replaceAll("_", " ")}</span>;
  return value || "—";
}

export default function AdminResourcePage() {
  const { resource } = useParams();
  const [viewing, setViewing] = useState(null); // outing shown read-only on this page (View)
  useEffect(() => { setViewing(null); setOpenRow(null); setListQuery(""); }, [resource]);
  const closeView = useCallback(() => setViewing(null), []);
  const [openRow, setOpenRow] = useState(null); // phones, Employees: the person opened in the list
  const [listQuery, setListQuery] = useState("");
  const config = configs[resource];
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState(null);
  const [values, setValues] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [employees, setEmployees] = useState([]);
  const needsEmployees = Boolean(config?.fields.some((field) => field.type === "attendees"));
  useEffect(() => { if (needsEmployees) apiRequest("/employees/").then(setEmployees).catch(() => {}); }, [needsEmployees]);
  // Outing being edited: its cars, who drives each, who sits in each, and the planned seat changes.
  const [seating, setSeating] = useState(EMPTY_SEATING);
  const [plan, setPlan] = useState(new Map());
  const loadSeating = useCallback(async (outing, keepPlan = false) => {
    const [cars, passengers, vehicles, drivers, people] = await Promise.all([apiRequest("/assignments/vehicle/"), apiRequest("/assignments/passenger/"),
      apiRequest("/vehicles/"), apiRequest("/drivers/"), apiRequest("/employees/")]);
    const mine = cars.filter((car) => car.outing === outing.id);
    const next = { vehicles: [], ovByVehicle: new Map(), drivers: new Map(), passengers: new Map(), otherDrivers: new Map(), driverRecords: drivers };
    // Every active car can be used; cars already on this outing are listed even if switched off since.
    vehicles.filter((vehicle) => vehicle.is_active || mine.some((row) => row.vehicle === vehicle.id))
      .forEach((vehicle) => next.vehicles.push({ id: vehicle.id, name: vehicle.name || vehicle.registration_number || "Car", seats: Math.max(vehicle.seat_capacity || 5, 1) }));
    mine.forEach((row) => {
      next.ovByVehicle.set(row.vehicle, row.id);
      const email = drivers.find((driver) => driver.id === row.driver)?.email?.toLowerCase();
      const person = email && people.find((employee) => employee.email?.toLowerCase() === email);
      if (person) next.drivers.set(person.id, row.vehicle);
      else next.otherDrivers.set(row.vehicle, true); // driver account not in Employees: leave this car's driver alone
    });
    passengers.forEach((passenger) => {
      const row = mine.find((car) => car.id === passenger.outing_vehicle);
      if (row) next.passengers.set(passenger.employee, { id: passenger.id, vehicleId: row.vehicle, hasPickup: passenger.pickup_latitude != null || Boolean(passenger.pickup_address) });
    });
    next.vehicles.sort((a, b) => a.name.localeCompare(b.name));
    setSeating(next);
    if (!keepPlan) {
      const seats = new Map();
      next.drivers.forEach((vehicleId, id) => seats.set(id, { role: "driver", vehicleId }));
      next.passengers.forEach((seat, id) => seats.set(id, { role: "passenger", vehicleId: seat.vehicleId }));
      setPlan(seats);
    }
  }, []);
  useEffect(() => {
    setSeating(EMPTY_SEATING); setPlan(new Map());
    if (!needsEmployees) return;
    // A new outing has no cars yet, but the admin can already plan them.
    loadSeating(editing || { id: null }).catch(() => {});
  }, [needsEmployees, editing, loadSeating]);

  const loadItems = useCallback(async () => {
    setLoading(true);
    setError("");
    try { setItems((await apiRequest(config.endpoint)).map(config.map)); }
    catch (requestError) { setError(requestError.message || `${config.title} could not be loaded.`); }
    finally { setLoading(false); }
  }, [config]);

  useEffect(() => { loadItems(); }, [loadItems]);
  const formTitle = useMemo(() => editing ? `Edit ${config.singular}` : `Add ${config.singular}`, [editing, config]);

  function beginCreate() {
    setEditing(null);
    setValues(Object.fromEntries(config.fields.map((field) => [field.name, field.defaultValue ?? (field.type === "checkbox" ? false : "")])));
    setFormOpen(true); setError(""); setNotice("");
  }

  function beginEdit(item) {
    setEditing(item);
    setValues(Object.fromEntries(config.fields.map((field) => [field.name, toInputValue(field, item[field.name])])));
    setFormOpen(true); setError(""); setNotice("");
  }

  async function save(event) {
    event.preventDefault(); setSaving(true); setError("");
    let createdNow = null; // a new outing that exists even if a later car step fails
    try {
      const payload = {};
      config.fields.forEach((field) => {
        const value = values[field.name];
        if (field.type === "checkbox") payload[field.name] = Boolean(value);
        else if (field.type === "number") payload[field.name] = value === "" ? "" : Number(value);
        else if (field.type === "attendees") payload[field.name] = (value || []).length
          ? [...new Set([...(value || []).map(Number), ...[...plan].filter(([, seat]) => seat).map(([id]) => id)])] : [];
        else if (field.type === "cars") {
          // Ticked cars, plus any car someone is planned in.
          const used = [...plan.values()].filter(Boolean).map((seat) => seat.vehicleId);
          payload[field.name] = [...new Set([...(value || []).map(Number), ...used, ...(seating.otherDrivers || new Map()).keys()])];
        }
        else if (field.type === "coord") payload[field.name] = value === "" || value == null ? null : Number(Number(value).toFixed(6));
        else payload[field.name] = value;
      });
      // Map point is optional: if it is half filled or not real numbers, save the outing without one.
      config.fields.filter((field) => field.type === "place").forEach((field) => {
        const lat = payload[field.latName];
        const lng = payload[field.lngName];
        if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
          payload[field.latName] = null; payload[field.lngName] = null;
        }
      });
      // Seat changes (outing form). Order matters: free seats and drivers first, save the outing, then seat people.
      const seatChanges = needsEmployees ? [...plan].filter(([id, seat]) => !sameSeat(currentSeat(seating, id), seat)) : [];
      const nameOf = (id) => personName(employees.find((employee) => employee.id === id) || { employee_id: `#${id}` });
      const vehicleName = (vehicleId) => seating.vehicles.find((vehicle) => vehicle.id === vehicleId)?.name || "the car";
      const step = async (who, request) => { try { return await request(); } catch (stepError) { throw new Error(`${who}: ${stepError.message}`); } };
      const ovFor = new Map(seating.ovByVehicle); // car -> its place on this outing
      const seated = new Map([...seating.passengers].map(([id, seat]) => [id, seat.id])); // passenger seats that still exist
      const later = []; // [employee, car] passengers to seat after the outing is saved
      const runSeatSteps = async (outingId) => {
        const plannedDriver = new Map();
        const plannedRiders = new Map();
        const keptDriver = new Set((seating.otherDrivers || new Map()).keys());
        plan.forEach((seat, id) => {
          if (seat?.role === "driver") plannedDriver.set(seat.vehicleId, id);
          if (seat?.role === "passenger") plannedRiders.set(seat.vehicleId, (plannedRiders.get(seat.vehicleId) || 0) + 1);
        });
        const noDriver = [...plannedRiders.keys()].filter((vehicleId) => !plannedDriver.has(vehicleId) && !keptDriver.has(vehicleId));
        if (noDriver.length) throw new Error(`${noDriver.map(vehicleName).join(", ")} ${noDriver.length === 1 ? "has" : "have"} passengers but no captain. Choose a captain.`);
        const passengerMoves = seatChanges.filter(([, seat]) => seat?.role === "passenger");
        // 1. People leaving a passenger seat for no car or for the wheel.
        for (const [id] of seatChanges) {
          if (seated.has(id) && plan.get(id)?.role !== "passenger") {
            await step(nameOf(id), () => apiRequest(`/assignments/passenger/${seated.get(id)}/`, { method: "DELETE" }));
            seated.delete(id);
          }
        }
        // 2. Passengers moving to a car already on the outing: move them now (keeps their pickup point).
        for (const [id, seat] of passengerMoves) {
          if (seated.has(id) && ovFor.has(seat.vehicleId)) {
            await step(nameOf(id), () => apiRequest(`/assignments/passenger/${seated.get(id)}/`, { method: "PATCH", body: JSON.stringify({ outing_vehicle: ovFor.get(seat.vehicleId) }) }));
          } else later.push([id, seat.vehicleId]);
        }
        // 3. Cars no one will be in any more come off the outing. (A passenger still inside moves to a brand-new car: seat them again later.)
        for (const [vehicleId, ovId] of [...ovFor]) {
          if (plannedDriver.has(vehicleId) || plannedRiders.has(vehicleId) || keptDriver.has(vehicleId)) continue;
          [...seating.passengers].filter(([id, seat]) => seat.vehicleId === vehicleId && seated.has(id)).forEach(([id]) => seated.delete(id));
          await step(vehicleName(vehicleId), () => apiRequest(`/assignments/vehicle/${ovId}/`, { method: "DELETE" }));
          ovFor.delete(vehicleId);
        }
        // 4. Drivers: a change can be made once the new driver isn't driving another car on this outing.
        let driverRecords = seating.driverRecords || [];
        const driverIdFor = async (employeeId) => {
          const person = employees.find((employee) => employee.id === employeeId);
          if (!person) throw new Error("Employee not found.");
          if (!person.is_driver) await apiRequest(`/employees/${person.id}/`, { method: "PATCH", body: JSON.stringify({ is_driver: true }) });
          let record = driverRecords.find((driver) => driver.email?.toLowerCase() === person.email?.toLowerCase());
          if (!record) { driverRecords = await apiRequest("/drivers/"); record = driverRecords.find((driver) => driver.email?.toLowerCase() === person.email?.toLowerCase()); }
          if (!record) throw new Error("Captain access could not be turned on for this employee.");
          return record.id;
        };
        // Captains of cars already on the outing change in one step on the server (two captains may trade cars).
        const captainChanges = [...plannedDriver].filter(([vehicleId, id]) => seating.drivers.get(id) !== vehicleId);
        const onOuting = captainChanges.filter(([vehicleId]) => ovFor.has(vehicleId));
        if (onOuting.length) {
          await step(onOuting.map(([, id]) => nameOf(id)).join(", "), () => apiRequest(`/outings/${outingId}/captains/`, {
            method: "POST", body: JSON.stringify({ cars: Object.fromEntries(onOuting.map(([vehicleId, id]) => [ovFor.get(vehicleId), id])) }),
          }));
        }
        // Cars new to this outing join with their captain.
        for (const [vehicleId, id] of captainChanges.filter(([vehicleId]) => !ovFor.has(vehicleId))) {
          const driverId = await step(nameOf(id), () => driverIdFor(id));
          ovFor.set(vehicleId, (await step(nameOf(id), () => apiRequest("/assignments/vehicle/", { method: "POST", body: JSON.stringify({ outing: outingId, vehicle: vehicleId, driver: driverId }) }))).id);
        }
      };
      // Editing: free seats first, then save the outing. New outing: create it first, then add its cars.
      if (editing && seatChanges.length) await runSeatSteps(editing.id);
      const saved = await apiRequest(editing ? `${config.endpoint}${editing.id}/` : config.endpoint, {
        method: editing ? "PATCH" : "POST", body: JSON.stringify(payload),
      });
      if (!editing && seatChanges.length && saved?.id) {
        createdNow = saved;
        await runSeatSteps(saved.id);
      }
      // 5. Passengers for cars that were just added to the outing.
      for (const [id, vehicleId] of later) {
        const body = { outing_vehicle: ovFor.get(vehicleId) };
        if (seated.has(id)) await step(nameOf(id), () => apiRequest(`/assignments/passenger/${seated.get(id)}/`, { method: "PATCH", body: JSON.stringify(body) }));
        else await step(nameOf(id), () => apiRequest("/assignments/passenger/", { method: "POST", body: JSON.stringify({ ...body, employee: id }) }));
      }
      createdNow = null;
      const seatNote = seatChanges.length ? ` ${seatChanges.length} seat change${seatChanges.length === 1 ? "" : "s"} saved.` : "";
      if (!editing && needsEmployees && saved?.id) {
        // New outing: stay in the form so the admin can tick who is coming and seat them.
        await loadItems();
        beginEdit(config.map(saved));
        setNotice(`Outing created.${seatNote}`);
        return;
      }
      setFormOpen(false); setNotice(`${config.singular[0].toUpperCase()}${config.singular.slice(1)} ${editing ? "updated" : "created"}.${seatNote}`);
      await loadItems();
    } catch (requestError) {
      if (createdNow) {
        // The outing exists; only some cars failed. Switch to editing it so saving again doesn't make a second outing.
        await loadItems().catch(() => {}); beginEdit(config.map(createdNow));
        setError(`Outing created, but not every car was saved: ${requestError.message} Check the cars and save again.`);
        return;
      }
      setError(requestError.message || "Please review the form and try again.");
      if (needsEmployees && editing) loadSeating(editing, true).catch(() => {}); // show what did get saved, keep the admin's choices
    }
    finally { setSaving(false); }
  }

  async function deactivate(item) {
    const identity = item.name || item.registration_number || item.employee_id || item.username;
    if (!window.confirm(`Are you sure you want to ${config.action.toLowerCase()} “${identity}”?`)) return;
    setError("");
    try {
      await apiRequest(`${config.endpoint}${item.id}/`, { method: "DELETE" });
      setNotice(`${config.singular[0].toUpperCase()}${config.singular.slice(1)} ${config.past}.`);
      await loadItems();
    } catch (requestError) { setError(requestError.message || `This ${config.singular} could not be updated.`); }
  }

  if (!config) return <div className="admin-page"><Link to="/admin">Return to admin dashboard</Link></div>;

  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">DIRECTORY</span><h1>{config.title}</h1><p>Manage your company {config.title.toLowerCase()} and their details.</p></div>
      <button className="admin-primary-link" onClick={beginCreate}>+ Add {config.singular}</button></div>
    {notice && <div className="notice notice-success admin-notice" role="status">{notice}<button onClick={() => setNotice("")}>×</button></div>}
    {error && !formOpen && <div className="notice notice-error admin-error" role="alert">{error}</div>}
    {viewing && items.some((item) => item.id === viewing) && <OutingSummary key={viewing} outing={items.find((item) => item.id === viewing)} onClose={closeView} />}
    {formOpen && <section className="admin-panel admin-form-panel">
      <div className="admin-panel-head"><div><span className="eyebrow">{editing ? "UPDATE DETAILS" : "NEW RECORD"}</span><h2>{formTitle}</h2></div>
        <button className="panel-close" onClick={() => setFormOpen(false)} aria-label="Close form">×</button></div>
      <form className="resource-form" onSubmit={save}>
        {config.fields.filter((field) => !field.hidden).map((field) => { if (field.type === "seats") return <SeatsField key={field.name} field={field} values={values} setValues={setValues} />; if (field.type === "photo") return <PhotoField key={field.name} field={field} values={values} setValues={setValues} />; if (field.type === "place") return <PlaceField key={field.name} field={field} values={values} setValues={setValues} />; if (field.type === "attendees") return <AttendeesField key={field.name} field={field} values={values} setValues={setValues} employees={employees} editing={editing} seating={seating} plan={plan} setPlan={setPlan} />; const Wrapper = field.type === "select" ? "div" : "label"; return <Wrapper className={`resource-field${field.full ? " field-full" : ""}`} key={field.name}>
          {field.type === "checkbox" ? <span className="checkbox-label"><input type="checkbox" checked={Boolean(values[field.name])}
            onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.checked }))} />{field.label}</span> : <>
            <span>{field.label}{(field.required || (!editing && field.requiredOnCreate)) && <b> *</b>}</span>
            {field.type === "select" ? <SearchSelect value={values[field.name] ?? field.defaultValue ?? ""}
              onChange={(value) => setValues((current) => ({ ...current, [field.name]: value }))} placeholder={`Choose ${field.label.toLowerCase()}`}
              options={field.options.map((option) => ({ value: option, label: option[0].toUpperCase() + option.slice(1).replaceAll("_", " ") }))} />
              : field.type === "textarea" ? <textarea rows="3" value={values[field.name] || ""}
                onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} />
                : <input type={field.type || "text"} min={field.min} placeholder={field.placeholder} required={field.required || (!editing && field.requiredOnCreate)}
                  value={values[field.name] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.name]: event.target.value }))} />}
          </>}
        </Wrapper>; })}
        {error && <div className="notice notice-error form-save-error" role="alert">{error}</div>}
        <div className="resource-form-actions"><button type="button" className="secondary-button" onClick={() => setFormOpen(false)}>Cancel</button>
          <button className="admin-primary-link" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : `Create ${config.singular}`}</button></div>
      </form>
    </section>}
    {(() => {
      // Outings: finished (completed) ones move to their own list and can no longer be edited.
      const isFinished = (item) => resource === "outings" && item.status === "completed";
      const current = items.filter((item) => !isFinished(item));
      const finished = items.filter(isFinished);
      const actions = (item, done) => <>{done && <button type="button" className="table-view" onClick={() => setViewing(item.id)} title="View cars, captains and passengers">
            <svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path d="M1.8 10S5 4.5 10 4.5 18.2 10 18.2 10 15 15.5 10 15.5 1.8 10 1.8 10Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /><circle cx="10" cy="10" r="2.6" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>View</button>}
            {!done && resource !== "outings" && <button onClick={() => beginEdit(item)}>Edit</button>}{((resource === "outings" && !done) || (resource !== "outings" && item.is_active !== false && item.status !== "cancelled" && item.status !== "completed")) && <button className="deactivate-action" onClick={() => deactivate(item)}>{config.action}</button>}</>;
      // Phones: Employees, Cars and Outings as a compact list; tap a row to open its details and buttons (laptops keep the table).
      const shortDate = (value) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "—");
      const rowView = (item) => {
        if (resource === "vehicles") return {
          avatar: item.photo ? <img src={item.photo} alt="" /> : "🚗", title: item.name, sub: [item.plate_number, `${item.seat_capacity || 5} seats`].filter(Boolean).join(" · "),
          off: item.is_active === false, search: [item.name, item.plate_number],
          details: [["Car number", item.plate_number || "—"], ["Seats", displayValue(item, { key: "seat_capacity", type: "seats" })], ["Status", displayValue(item, { key: "is_active", type: "active" })]],
        };
        if (resource === "outings") return {
          avatar: item.date ? <span className="emp-day"><b>{new Date(`${item.date}T00:00:00`).getDate()}</b>{new Date(`${item.date}T00:00:00`).toLocaleDateString([], { month: "short" })}</span> : "📅",
          title: item.name, sub: shortDate(item.date), tag: displayValue(item, { key: "status", type: "status" }), search: [item.name, item.destination, item.date],
          details: [["Date", shortDate(item.date)], ["Destination", item.destination || "—"], ["Coming", (item.attendees || []).length ? `${item.attendees.length} people` : "—"], ["Status", displayValue(item, { key: "status", type: "status" })]],
        };
        return {
          avatar: (item.name || "?").slice(0, 1).toUpperCase(), title: item.name, sub: [item.employee_id, item.department].filter(Boolean).join(" · "),
          admin: item.is_admin, off: item.is_active === false, search: [item.name, item.employee_id, item.department, item.email],
          details: [["Email", item.email || "—"], ["Department", item.department || "—"], ["Admin", item.is_admin ? "Yes" : "No"], ["Status", displayValue(item, { key: "is_active", type: "active" })]],
        };
      };
      const compactList = (rows, done) => {
        const text = listQuery.trim().toLowerCase();
        const views = rows.map((item) => ({ item, view: rowView(item) }));
        const shown = text ? views.filter(({ view }) => view.search.join(" ").toLowerCase().includes(text)) : views;
        return <div className="emp-list">
          {!done && rows.length > 6 && <input className="emp-search" value={listQuery} onChange={(event) => setListQuery(event.target.value)} placeholder={`Search ${rows.length} ${config.title.toLowerCase()}`} />}
          <ul>{shown.map(({ item, view }) => { const open = openRow === item.id; return <li key={item.id} className={`${open ? "is-open" : ""}${view.off ? " is-inactive" : ""}`}>
            <button type="button" className="emp-row" aria-expanded={open} onClick={() => setOpenRow(open ? null : item.id)}>
              <i className={`emp-avatar${resource === "vehicles" ? " is-car" : ""}`}>{view.avatar}</i>
              <span className="emp-main"><b>{view.title || "—"}</b><small>{view.sub}</small></span>
              {view.admin && <em className="emp-admin">Admin</em>}
              {view.tag}
              {view.off !== undefined && <span className={`emp-dot${view.off ? " is-off" : ""}`} title={view.off ? "Inactive" : "Active"} />}
              <span className="emp-chevron" aria-hidden="true">{open ? "▴" : "▾"}</span>
            </button>
            {open && <div className="emp-details">
              <dl>{view.details.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
              <div className="table-actions rc-actions">{actions(item, done)}</div>
            </div>}
          </li>; })}</ul>
          {!shown.length && <p className="emp-empty">No match for “{listQuery}”.</p>}
        </div>;
      };
      // Phones, Cars and Outings: styled cards showing only the top line; tap to open the rest.
      const cards = (rows, done) => <ul className="resource-cards">{rows.map((item) => { const view = rowView(item); const open = openRow === item.id;
        return <li key={item.id} className={`resource-card rc-${resource === "vehicles" ? (item.is_active === false ? "inactive" : "active") : item.status}${open ? " is-open" : ""}`}>
          <button type="button" className="rc-head" aria-expanded={open} onClick={() => setOpenRow(open ? null : item.id)}>
            {resource === "vehicles" ? (item.photo ? <img className="rc-photo" src={item.photo} alt="" /> : <span className="rc-photo is-empty">🚗</span>)
              : <span className="rc-photo rc-date">{view.avatar}</span>}
            <span className="rc-title"><strong>{item.name || "—"}</strong>
              <small>{resource === "vehicles" ? (item.plate_number ? <span className="rc-plate">{item.plate_number}</span> : "No car number") : `📅 ${shortDate(item.date)}`}</small></span>
            {resource === "vehicles" ? displayValue(item, { key: "is_active", type: "active" }) : displayValue(item, { key: "status", type: "status" })}
            <span className="rc-chevron" aria-hidden="true">{open ? "▴" : "▾"}</span>
          </button>
          {open && <>
            <dl className="rc-facts">{resource === "outings" ? <>
              <div><dt>📍 Destination</dt><dd>{item.destination || "—"}</dd></div>
              <div><dt>👥 Coming</dt><dd>{(item.attendees || []).length ? `${item.attendees.length} people` : "—"}</dd></div>
            </> : <>
              <div><dt>🔢 Car number</dt><dd>{item.plate_number || "—"}</dd></div>
              <div><dt>💺 Seats</dt><dd>{displayValue(item, { key: "seat_capacity", type: "seats" })}</dd></div>
            </>}</dl>
            <div className="table-actions rc-actions">{actions(item, done)}</div>
          </>}
        </li>; })}</ul>;
      const cardsOn = resource === "vehicles" || resource === "outings";
      const listOn = resource === "employees";
      const table = (rows, done) => <>{cardsOn && cards(rows, done)}{listOn && compactList(rows, done)}<div className={`admin-table-wrap${listOn || cardsOn ? " has-cards" : ""}`}><table className={`admin-table${resource === "outings" ? " outings-table" : ""}`}>
        {/* Outings: the same fixed columns in both lists; long text wraps. */}
        {resource === "outings" && <colgroup><col className="oc-name" /><col className="oc-date" /><col className="oc-dest" /><col className="oc-coming" /><col className="oc-status" /><col className="oc-actions" /></colgroup>}
        <thead><tr>{config.columns.map((column) => <th key={column.key}>{column.label}</th>)}<th>ACTIONS</th></tr></thead>
        <tbody>{rows.map((item) => <tr key={item.id}>{config.columns.map((column) => <td key={column.key} className={["name", "registration_number", "employee_id"].includes(column.key) ? "table-primary" : ""}>{displayValue(item, column)}</td>)}
          <td><div className="table-actions">{actions(item, done)}</div></td>
        </tr>)}</tbody>
      </table></div></>;
      return <>
        <section className="admin-panel resource-table-panel"><div className="admin-panel-head"><div><span className="eyebrow">{current.length} RECORDS</span><h2>{resource === "outings" ? "Upcoming outings" : `${config.title} list`}</h2></div>
          <button className="refresh-button" onClick={loadItems} disabled={loading}>↻ Refresh</button></div>
          {loading ? <div className="admin-table-empty">Loading {config.title.toLowerCase()}…</div> : current.length ? table(current, false)
            : <div className="admin-table-empty"><span>No {resource === "outings" ? "upcoming outings" : `${config.title.toLowerCase()} found`}.</span><button onClick={beginCreate}>Add {resource === "outings" ? "an" : "the first"} {config.singular}</button></div>}
        </section>
        {!loading && finished.length > 0 && <section className="admin-panel resource-table-panel finished-panel"><div className="admin-panel-head"><div><span className="eyebrow">{finished.length} COMPLETED</span><h2>Finished trips</h2>
          <p className="finished-note">Outings complete by themselves the day after their date. They no longer appear in Assignments or Outing preview.</p></div></div>
          {table(finished, true)}
        </section>}
      </>;
    })()}
  </div>;
}


