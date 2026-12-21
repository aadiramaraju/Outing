import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { apiRequest } from "../api/client.js";
import SearchSelect from "../components/SearchSelect.jsx";
import MultiSearchSelect from "../components/MultiSearchSelect.jsx";
import "../outing-preview.css";

const CLOSED = ["cancelled", "completed"];
const fullName = (person) => person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || person.username || "—" : "—";
const formatTime = (value) => value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";
const initials = (name) => name.split(" ").filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase() || "?";
const DEFAULT_SEATS = 5;
const NEW_CAR = "new"; // car select value for "create a new car with this name"

export default function AdminOutingPreviewPage() {
  const [outings, setOutings] = useState([]);
  const [cars, setCars] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [passengers, setPassengers] = useState([]);
  // Opened with "View" from Outings: ?outing=<id>&view=1 shows that outing read-only.
  const [params] = useSearchParams();
  const viewOnly = params.get("view") === "1";
  const [outingId, setOutingId] = useState(params.get("outing") || "");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  // editor: null, or { assignmentId (null = new car), carId, driverId, selected: [employee ids], moves: { employeeId: assignmentId } }
  const [editor, setEditor] = useState(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [outingRows, carRows, driverRows, employeeRows, assignmentRows, passengerRows] = await Promise.all([
        apiRequest("/outings/"), apiRequest("/vehicles/"), apiRequest("/drivers/"),
        apiRequest("/employees/"), apiRequest("/assignments/vehicle/"), apiRequest("/assignments/passenger/"),
      ]);
      setOutings(outingRows);
      setCars(carRows);
      setDrivers(driverRows);
      setEmployees(employeeRows);
      setAssignments(assignmentRows);
      setPassengers(passengerRows);
    } catch (requestError) {
      setError(requestError.message || "Outing information could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const carById = useMemo(() => new Map(cars.map((car) => [car.id, car])), [cars]);
  const driverById = useMemo(() => new Map(drivers.map((driver) => [driver.id, driver])), [drivers]);
  const employeeById = useMemo(() => new Map(employees.map((employee) => [employee.id, employee])), [employees]);
  const employeeByEmail = useMemo(() => new Map(employees.filter((e) => e.email).map((e) => [e.email.toLowerCase(), e])), [employees]);

  const outing = outings.find((row) => String(row.id) === outingId);
  const closed = outing && (CLOSED.includes(outing.status) || viewOnly);
  const outingCars = assignments.filter((row) => String(row.outing) === outingId)
    .sort((a, b) => (carById.get(a.vehicle)?.name || "").localeCompare(carById.get(b.vehicle)?.name || ""));
  const carIds = new Set(outingCars.map((row) => row.id));
  const outingPassengers = passengers.filter((row) => carIds.has(row.outing_vehicle));
  const passengerByEmployee = new Map(outingPassengers.map((row) => [String(row.employee), row]));
  const passengersOf = (assignmentId) => outingPassengers.filter((row) => row.outing_vehicle === assignmentId)
    .sort((a, b) => (a.pickup_time ? new Date(a.pickup_time) : Infinity) - (b.pickup_time ? new Date(b.pickup_time) : Infinity) || a.id - b.id);
  const carName = (assignmentId) => carById.get(outingCars.find((row) => row.id === assignmentId)?.vehicle)?.name || "another car";
  // Passenger seats: a car's seats include the driver's.
  const capacityOf = (assignment) => Math.max((carById.get(assignment.vehicle)?.seat_capacity || DEFAULT_SEATS) - 1, 0);
  const driverEmployeeOf = (assignment) => {
    const driver = driverById.get(assignment.driver);
    return driver?.email ? employeeByEmail.get(driver.email.toLowerCase()) : undefined;
  };
  const driverNameOf = (assignment) => fullName(driverEmployeeOf(assignment) || driverById.get(assignment.driver));
  const driverIds = new Set(outingCars.map((row) => String(driverEmployeeOf(row)?.id ?? "")));
  // Only people ticked as coming to this outing (everyone, if the list hasn't been filled in).
  const comingIds = new Set((outing?.attendees || []).map(String));
  const isComing = (employee) => !comingIds.size || comingIds.has(String(employee.id));
  const unassignedEmployees = employees.filter((employee) => employee.is_active && isComing(employee)
    && !driverIds.has(String(employee.id)) && !passengerByEmployee.has(String(employee.id)));
  // Only the cars chosen for this outing (all cars if none were chosen), not already in use.
  const chosenCarIds = new Set((outing?.cars || []).map(Number));
  const freeCars = cars.filter((car) => car.is_active && (!chosenCarIds.size || chosenCarIds.has(car.id)) && !outingCars.some((row) => row.vehicle === car.id));
  const totalSeats = outingCars.reduce((sum, row) => sum + capacityOf(row), 0);
  const employeeHint = (employee) => [employee.employee_id, employee.department].filter(Boolean).join(" · ");

  // ----- editor helpers -----
  const editorSelected = new Set(editor?.selected || []);
  const editorCapacity = Math.max((editor ? (carById.get(Number(editor.carId))?.seat_capacity || DEFAULT_SEATS) : DEFAULT_SEATS) - 1, 0);
  const editorMoves = editor?.moves || {};
  // Where a selected employee ends up: this car, or another car picked in "Move to".
  const targetOf = (id) => editorMoves[id] ?? editor?.assignmentId;
  const staying = editor ? editor.selected.filter((id) => targetOf(id) === editor.assignmentId) : [];

  // Seats a car will have once the open editor is saved.
  function projectedCount(assignment) {
    if (editor?.assignmentId === assignment.id) return staying.length;
    if (!editor) return passengersOf(assignment.id).length;
    const kept = passengersOf(assignment.id).filter((row) => {
      const id = String(row.employee);
      if (captainChanged && id === editor.driverId) return false; // becomes captain of the edited car
      return !editorSelected.has(id) || targetOf(id) === assignment.id;
    }).length;
    const incoming = Object.entries(editorMoves).filter(([id, target]) => target === assignment.id
      && editorSelected.has(id) && passengerByEmployee.get(id)?.outing_vehicle !== assignment.id).length;
    return kept + incoming;
  }

  // Everyone who can ride in the car being edited: its passengers, people in other cars (they will move), and unassigned people.
  function passengerOptions() {
    const full = staying.length >= editorCapacity;
    return employees
      .filter((employee) => {
        const id = String(employee.id);
        if (editorSelected.has(id)) return true;
        if (!employee.is_active || !isComing(employee) || driverIds.has(id) || id === editor.driverId) return false;
        // A new car takes only employees who are not in any car yet.
        if (!editor.assignmentId && passengerByEmployee.has(id)) return false;
        return true;
      })
      .map((employee) => {
        const id = String(employee.id);
        const current = passengerByEmployee.get(id);
        const where = !current ? "Not in a car" : current.outing_vehicle === editor.assignmentId ? "In this car" : `In ${carName(current.outing_vehicle)} → moves here`;
        return { value: id, label: fullName(employee), hint: [employee.employee_id, where].filter(Boolean).join(" · "), disabled: full };
      })
      .sort((a, b) => Number(editorSelected.has(b.value)) - Number(editorSelected.has(a.value)) || a.label.localeCompare(b.label));
  }

  function chooseOuting(value) {
    setOutingId(value);
    setEditor(null);
    setNotice("");
    setError("");
  }

  function startEdit(assignment) {
    const captain = String(driverEmployeeOf(assignment)?.id ?? "");
    setEditor({
      assignmentId: assignment.id, carId: String(assignment.vehicle), driverId: captain, originalCaptain: captain,
      selected: passengersOf(assignment.id).map((row) => String(row.employee)), moves: {},
      removedCaptain: false, addedOldCaptain: false, swapWith: null,
    });
    setNotice("");
    setError("");
  }

  function startNewCar() {
    // No free car left: start straight on "New car" so the admin only types its name.
    setEditor({ assignmentId: null, carId: freeCars.length ? "" : NEW_CAR, newCarName: "", driverId: "", selected: [], moves: {} });
    setNotice("");
    setError("");
  }

  const setSelected = (selected) => setEditor((current) => {
    const moves = Object.fromEntries(Object.entries(current.moves).filter(([id]) => selected.includes(id)));
    return { ...current, selected, moves };
  });
  const setMove = (id, target) => setEditor((current) => {
    const moves = { ...current.moves };
    if (Number(target) === current.assignmentId) delete moves[id]; else moves[id] = Number(target);
    return { ...current, moves };
  });

  // Change the captain of the car being edited. The new captain leaves their passenger seat; the old captain
  // becomes a passenger here (the admin can then move or remove them), or, when the new captain is the
  // captain of another car, the two captains trade cars.
  const captainCarOf = (id) => outingCars.find((row) => row.id !== editor?.assignmentId && String(driverEmployeeOf(row)?.id ?? "") === id);
  function setCaptain(nextId) {
    setEditor((current) => {
      const old = current.originalCaptain;
      let selected = [...current.selected];
      const moves = { ...current.moves };
      // undo the previous choice
      if (current.removedCaptain && current.driverId) selected.push(current.driverId);
      if (current.addedOldCaptain) { selected = selected.filter((id) => id !== old); delete moves[old]; }
      const next = { ...current, driverId: nextId, removedCaptain: false, addedOldCaptain: false, swapWith: null };
      if (nextId && nextId !== old) {
        if (selected.includes(nextId)) { selected = selected.filter((id) => id !== nextId); next.removedCaptain = true; }
        const swap = captainCarOf(nextId);
        if (swap) next.swapWith = swap.id;
        else if (old && !selected.includes(old)) { selected.push(old); next.addedOldCaptain = true; }
      }
      return { ...next, selected, moves };
    });
  }
  const captainChanged = Boolean(editor?.assignmentId && editor.driverId && editor.driverId !== editor.originalCaptain);
  // Who can be captain of the car being edited, with where they are now.
  function captainOptions(assignment) {
    const old = editor.originalCaptain;
    const here = new Set(passengersOf(assignment.id).map((row) => String(row.employee)));
    const rank = { now: 0, here: 1, other: 2, swap: 3, free: 4 };
    return employees
      .filter((employee) => String(employee.id) === old || (employee.is_active && isComing(employee)))
      .map((employee) => {
        const id = String(employee.id);
        const swap = captainCarOf(id);
        const seat = passengerByEmployee.get(id);
        const kind = id === old ? "now" : here.has(id) ? "here" : swap ? "swap" : seat ? "other" : "free";
        const hint = { now: "Captain now", here: "Passenger in this car", swap: `Captain of ${carName(swap?.id)} · swap captains`,
          other: `Passenger in ${carName(seat?.outing_vehicle)}`, free: "Not in a car" }[kind];
        return { value: id, label: fullName(employee), hint: [employee.employee_id, hint].filter(Boolean).join(" · "), kind };
      })
      .sort((x, y) => rank[x.kind] - rank[y.kind] || x.label.localeCompare(y.label))
      .map(({ kind, ...option }) => option);
  }

  const original = editor?.assignmentId ? passengersOf(editor.assignmentId).map((row) => String(row.employee)) : [];
  const hasChanges = editor && (!editor.assignmentId
    || editor.selected.length !== original.length || editor.selected.some((id) => !original.includes(id))
    || Object.keys(editor.moves).length > 0 || captainChanged);
  const canSave = editor && !saving && editor.carId && (editor.carId !== NEW_CAR || editor.newCarName?.trim()) && editor.driverId && staying.length <= editorCapacity && hasChanges;

  async function saveEditor() {
    if (!canSave) return;
    setSaving(true);
    setError("");
    try {
      let assignmentId = editor.assignmentId;
      let driverName = "";
      let carId = Number(editor.carId);
      let newCarName = "";
      if (!assignmentId && editor.carId === NEW_CAR) {
        // Same as Cars → add car: only a name is needed (5 seats).
        const createdCar = await apiRequest("/vehicles/", { method: "POST", body: JSON.stringify({ name: editor.newCarName.trim() }) });
        carId = createdCar.id;
        newCarName = createdCar.name;
        // A brand-new car joins this outing's chosen cars.
        if (chosenCarIds.size) await apiRequest(`/outings/${outing.id}/`, { method: "PATCH", body: JSON.stringify({ cars: [...chosenCarIds, carId] }) });
      }
      if (!assignmentId) {
        const employee = employeeById.get(Number(editor.driverId));
        driverName = fullName(employee);
        if (!employee.is_driver) {
          await apiRequest(`/employees/${employee.id}/`, { method: "PATCH", body: JSON.stringify({ is_driver: true }) });
        }
        const currentDrivers = await apiRequest("/drivers/");
        const driver = currentDrivers.find((row) => row.email?.toLowerCase() === employee.email?.toLowerCase());
        if (!driver) throw new Error("Captain access could not be turned on for the selected employee.");
        const created = await apiRequest("/assignments/vehicle/", {
          method: "POST", body: JSON.stringify({ outing: Number(outingId), vehicle: carId, driver: driver.id }),
        });
        assignmentId = created.id;
      }
      let captainNote = "";
      if (captainChanged) {
        // One step on the server: the new captain leaves their seat; trading captains is allowed.
        const cars = { [editor.assignmentId]: Number(editor.driverId) };
        if (editor.swapWith) cars[editor.swapWith] = Number(editor.originalCaptain);
        await apiRequest(`/outings/${outingId}/captains/`, { method: "POST", body: JSON.stringify({ cars }) });
        captainNote = `${fullName(employeeById.get(Number(editor.driverId)))} is now captain${editor.swapWith ? `, ${fullName(employeeById.get(Number(editor.originalCaptain)))} is captain of ${carName(editor.swapWith)}` : ""}`;
      }
      const selected = new Set(editor.selected);
      let removed = 0; let moved = 0; let added = 0; let sent = 0;
      // 1. free seats: take out passengers who were unticked
      for (const row of editor.assignmentId ? passengersOf(editor.assignmentId) : []) {
        if (captainChanged && String(row.employee) === editor.driverId) continue; // the server already freed this seat
        if (!selected.has(String(row.employee))) {
          await apiRequest(`/assignments/passenger/${row.id}/`, { method: "DELETE" });
          removed += 1;
        }
      }
      // 2. send people to the car picked in "Move to"
      for (const id of editor.selected) {
        const target = editor.moves[id];
        if (!target) continue;
        const current = passengerByEmployee.get(id);
        if (current?.outing_vehicle === target) continue;
        if (current) {
          await apiRequest(`/assignments/passenger/${current.id}/`, { method: "PATCH", body: JSON.stringify({ outing_vehicle: target }) });
        } else {
          await apiRequest("/assignments/passenger/", {
            method: "POST", body: JSON.stringify({ outing_vehicle: target, employee: Number(id), pickup_address: "", pickup_time: null }),
          });
        }
        sent += 1;
      }
      // 3. move people from other cars into this car, then add unassigned people
      for (const id of editor.selected) {
        if (editor.moves[id]) continue;
        const current = passengerByEmployee.get(id);
        if (current?.outing_vehicle === assignmentId) continue;
        if (current) {
          await apiRequest(`/assignments/passenger/${current.id}/`, { method: "PATCH", body: JSON.stringify({ outing_vehicle: assignmentId }) });
          moved += 1;
        } else {
          await apiRequest("/assignments/passenger/", {
            method: "POST", body: JSON.stringify({ outing_vehicle: assignmentId, employee: Number(id), pickup_address: "", pickup_time: null }),
          });
          added += 1;
        }
      }
      const name = newCarName || carById.get(carId)?.name || "Car";
      const parts = [captainNote, added && `${added} added`, moved && `${moved} moved in`, sent && `${sent} moved to another car`, removed && `${removed} removed`].filter(Boolean);
      setNotice(editor.assignmentId
        ? `${name} updated${parts.length ? `: ${parts.join(", ")}` : ""}.`
        : `${name} added with ${driverName} as captain${staying.length ? ` and ${staying.length} passenger${staying.length === 1 ? "" : "s"}` : ""}.`);
      setEditor(null);
      await loadData();
    } catch (requestError) {
      setError(requestError.message || "Changes could not be saved. Refresh to see what was saved.");
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function deleteCar(assignment) {
    const name = carById.get(assignment.vehicle)?.name || "this car";
    const count = passengersOf(assignment.id).length;
    const extra = count ? ` Its ${count} passenger${count === 1 ? "" : "s"} will become unassigned.` : "";
    if (!window.confirm(`Delete ${name} from ${outing.name}?${extra}`)) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await apiRequest(`/assignments/vehicle/${assignment.id}/`, { method: "DELETE" });
      setNotice(`${name} deleted from the outing.${count ? ` ${count} passenger${count === 1 ? " is" : "s are"} now unassigned.` : ""}`);
      await loadData();
    } catch (requestError) {
      setError(requestError.message || "This car could not be deleted.");
    } finally {
      setSaving(false);
    }
  }

  function renderPassengerPicker() {
    const count = staying.length;
    return <div className="car-picker">
      <div className="field"><span>Passengers <em className="picker-count">{count + 1} / {editorCapacity + 1} seats</em></span>
        <MultiSearchSelect value={editor.selected} onChange={setSelected} options={passengerOptions()}
          placeholder={editor.assignmentId ? "Select employees for this car" : "Select unassigned employees"} summary={count ? `${count} employee${count === 1 ? "" : "s"} selected` : ""}
          searchPlaceholder="Search by name or ID…" emptyText={editor.assignmentId ? "No employees available" : "Everyone is already in a car"} />
      </div>
      {count >= editorCapacity && <small className="picker-note">This car is full. Untick someone to choose another employee.</small>}
    </div>;
  }

  function renderEditorFoot() {
    return <footer className="preview-card-foot">
      <button type="button" className="secondary-button" onClick={() => setEditor(null)} disabled={saving}>Cancel</button>
      <button type="button" className="admin-primary-link" onClick={saveEditor} disabled={!canSave}>
        {saving ? "Saving…" : editor.assignmentId ? "Save" : "Add car"}</button>
    </footer>;
  }

  function renderAddCard() {
    if (editor?.assignmentId !== null || !editor) {
      return <button type="button" className="add-car-card" onClick={startNewCar} disabled={Boolean(editor)}>
        <span className="add-car-plus">+</span>
        <strong>Add car</strong>
        <small>{freeCars.length ? "Choose a car or add a new one, then the captain and employees" : "All chosen cars are on this outing. Add a new car by its name."}</small>
      </button>;
    }
    const driverOptions = unassignedEmployees.filter((employee) => !editorSelected.has(String(employee.id)))
      .map((employee) => ({ value: employee.id, label: fullName(employee), hint: employeeHint(employee) }));
    return <article className="preview-card preview-card-editing add-car-form">
      <header className="preview-card-head"><div className="preview-card-title"><h3>Add a car</h3><small>To {outing.name}</small></div></header>
      <div className="add-car-fields">
        <div className="field"><span>Car</span>
          <SearchSelect value={editor.carId} onChange={(value) => setEditor((current) => ({ ...current, carId: value }))}
            options={[...freeCars.map((car) => ({ value: car.id, label: car.name || car.registration_number, hint: `${car.seat_capacity} seats` })),
              { value: NEW_CAR, label: "+ New car", hint: "type its name" }]}
            placeholder="Choose a car" searchPlaceholder="Search cars…" emptyText="No free cars" /></div>
        {editor.carId === NEW_CAR && <label className="field"><span>New car name</span>
          <input className="new-car-input" value={editor.newCarName} autoFocus maxLength={80} placeholder="e.g. Swift, Innova, Kiran's car"
            onChange={(event) => setEditor((current) => ({ ...current, newCarName: event.target.value }))} />
          <small className="picker-note">Saved in Cars with 5 seats, like adding a car there.</small></label>}
        <div className="field"><span>Captain of the car</span>
          <SearchSelect value={editor.driverId} onChange={(value) => setEditor((current) => ({ ...current, driverId: value }))}
            options={driverOptions} placeholder="Choose an employee" searchPlaceholder="Search by name or ID…" emptyText="No free employees" /></div>
        {renderPassengerPicker()}
        {editor.selected.length > 0 && <ul className="picked-list">{editor.selected.map((id) => {
          const current = passengerByEmployee.get(id);
          return <li key={id}><span className="avatar">{initials(fullName(employeeById.get(Number(id))))}</span>
            <div className="passenger-info"><strong>{fullName(employeeById.get(Number(id)))}</strong>{current && <em>Moving from {carName(current.outing_vehicle)}</em>}</div></li>;
        })}</ul>}
      </div>
      {renderEditorFoot()}
    </article>;
  }

  function renderCard(assignment) {
    const car = carById.get(assignment.vehicle);
    const editing = editor?.assignmentId === assignment.id;
    const count = projectedCount(assignment);
    const capacity = capacityOf(assignment);
    const driverName = driverNameOf(assignment);
    // While editing, show the selection; other cards show who is about to leave.
    const rows = editing
      ? editor.selected.map((id) => ({ id, employee: employeeById.get(Number(id)), passenger: passengerByEmployee.get(id) }))
      : passengersOf(assignment.id).map((row) => ({ id: String(row.employee), employee: employeeById.get(row.employee), passenger: row }));
    // People the open editor is sending into this card from "Move to".
    const incoming = editor && !editing ? editor.selected.filter((id) => editorMoves[id] === assignment.id
      && passengerByEmployee.get(id)?.outing_vehicle !== assignment.id) : [];
    const otherCars = outingCars.filter((row) => row.id !== assignment.id);

    return <article key={assignment.id} className={`preview-card${editing ? " preview-card-editing" : ""}${editor && !editing ? " preview-card-dim" : ""}`}>
      <header className="preview-card-head">
        {car?.photo ? <img className="car-photo" src={car.photo} alt="" /> : <div className="car-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24"><path d="M5 16V11.5l1.7-4.2A2 2 0 0 1 8.6 6h6.8a2 2 0 0 1 1.9 1.3l1.7 4.2V16M5 16h14M5 16v2m14-2v2M4 11.5h16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /><circle cx="8" cy="13.6" r="1" fill="currentColor" /><circle cx="16" cy="13.6" r="1" fill="currentColor" /></svg>
        </div>}
        <div className="preview-card-title"><h3>{car?.name || "Car"}</h3>
          <small>{car?.plate_number && <span className="card-plate">{car.plate_number}</span>}{capacity + 1} seats · {Math.max(0, capacity - count)} free</small></div>
        <span className={`seat-pill${count > capacity ? " seat-pill-full" : count === capacity ? " seat-pill-done" : ""}`}>{count + 1} / {capacity + 1}</span>
      </header>
      <div className="seat-dots" aria-label={`${count + 1} of ${capacity + 1} seats taken`}>
        {Array.from({ length: Math.max(capacity, count) + 1 }, (_, index) =>
          <i key={index} className={index === 0 ? "dot-captain" : index <= count ? (index > capacity ? "dot-over" : "dot-taken") : ""} />)}
        <span>{count > capacity ? `${count - capacity} over` : `${capacity - count} free`}</span>
      </div>

      {editing ? <div className="driver-row driver-row-edit">
        <span className="avatar avatar-driver">{initials(fullName(employeeById.get(Number(editor.driverId))) || driverName)}</span>
        <div className="captain-pick"><small>Captain</small>
          <SearchSelect value={editor.driverId} onChange={(value) => setCaptain(String(value))} ariaLabel="Captain of this car"
            options={captainOptions(assignment)} placeholder="Choose the captain" searchPlaceholder="Search by name or ID…" emptyText="No one available" />
          {captainChanged && <em className="captain-change-note">{editor.swapWith
            ? `Swap: ${fullName(employeeById.get(Number(editor.originalCaptain)))} becomes captain of ${carName(editor.swapWith)}.`
            : `${fullName(employeeById.get(Number(editor.originalCaptain)))} becomes a passenger below. Move or remove them there.`}</em>}
        </div>
        <span className="role-tag">CAPTAIN</span>
      </div> : <div className={`driver-row${editor?.swapWith === assignment.id ? " is-swapping" : ""}`}>
        <span className="avatar avatar-driver">{initials(driverName)}</span>
        <div><strong>{driverName}</strong><small>{editor?.swapWith === assignment.id
          ? `Swapping: ${fullName(employeeById.get(Number(editor.originalCaptain)))} becomes captain here`
          : `Captain${driverEmployeeOf(assignment)?.employee_id ? ` · ${driverEmployeeOf(assignment).employee_id}` : ""}`}</small></div>
        <span className="role-tag">CAPTAIN</span>
      </div>}

      {editing && <div className="add-car-fields edit-picker">{renderPassengerPicker()}</div>}

      <ul className="passenger-list">
        {!rows.length && !incoming.length && <li className={`passenger-none${editing ? "" : " passenger-none-overlay"}`}>{editing ? "No passengers selected" : "No passengers yet"}</li>}
        {rows.map(({ id, employee, passenger }) => {
          const name = fullName(employee);
          const toCaptain = !editing && captainChanged && id === editor.driverId;
          const target = toCaptain ? editor.assignmentId : editing ? targetOf(id) : editor && editorSelected.has(id) ? targetOf(id) : assignment.id;
          const movingOut = target !== assignment.id;
          const leaving = !editing && movingOut;
          const arriving = editing && !movingOut && passenger?.outing_vehicle !== assignment.id;
          const goingTo = movingOut ? carName(target) : "";
          return <li key={id} className={`${movingOut ? "is-leaving" : ""}${arriving ? " is-arriving" : ""}`}>
            <span className="avatar">{initials(name)}</span>
            <div className="passenger-info">
              <strong>{name}</strong>
              <small>{[employee?.employee_id, formatTime(passenger?.pickup_time)].filter(Boolean).join(" · ")}</small>
              {passenger?.pickup_address && <span className="pickup-line" title={passenger.pickup_address}>
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17s5-4.6 5-8.6A5 5 0 0 0 5 8.4C5 12.4 10 17 10 17Z" fill="none" stroke="currentColor" strokeWidth="1.6" /><circle cx="10" cy="8.5" r="1.7" fill="currentColor" /></svg>
                {passenger.pickup_address}</span>}
              {toCaptain ? <em>Becomes captain of {carName(editor.assignmentId)}</em>
                : leaving && <em>Moving to {editor.assignmentId === target ? carById.get(Number(editor.carId))?.name || "the edited car" : goingTo}</em>}
              {editing && movingOut && <em>Moving to {goingTo}</em>}
              {arriving && <em>{passenger ? `Moving from ${carName(passenger.outing_vehicle)}` : id === editor.originalCaptain ? "Was captain · now a passenger" : "New passenger"}</em>}
            </div>
            {editing && <div className="passenger-edit">
              {otherCars.length > 0 && <SearchSelect value={target} onChange={(value) => setMove(id, value)} ariaLabel={`Car for ${name}`}
                options={[{ value: assignment.id, label: `Keep in ${car?.name || "this car"}`, disabled: !movingOut ? false : staying.length >= capacity },
                  ...otherCars.map((row) => ({
                    value: row.id, label: `Move to ${carById.get(row.vehicle)?.name || "car"}`,
                    hint: `${projectedCount(row) + 1} / ${capacityOf(row) + 1} seats`,
                    disabled: projectedCount(row) >= capacityOf(row) && target !== row.id,
                  }))]} searchPlaceholder="Search cars…" />}
              <button type="button" className="icon-button" title="Remove from this car"
                onClick={() => setSelected(editor.selected.filter((item) => item !== id))}>×</button>
            </div>}
          </li>;
        })}
        {incoming.map((id) => {
          const employee = employeeById.get(Number(id));
          const passenger = passengerByEmployee.get(id);
          return <li key={`in-${id}`} className="is-arriving">
            <span className="avatar">{initials(fullName(employee))}</span>
            <div className="passenger-info"><strong>{fullName(employee)}</strong><small>{employee?.employee_id}</small>
              <em>{passenger ? `Moving in from ${carName(passenger.outing_vehicle)}` : "New passenger"}</em></div>
          </li>;
        })}
        {/* One slot per empty seat, so every card is as tall as a full car. */}
        {!editing && Array.from({ length: Math.max(0, capacity - rows.length - incoming.length) }, (_, index) =>
          <li key={`spacer-${index}`} className="seat-empty" aria-hidden="true">
            <span className="avatar">+</span><div className="passenger-info"><strong>Empty seat</strong></div>
          </li>)}
      </ul>

      {!closed && (editing ? renderEditorFoot() : <footer className="preview-card-foot">
        <button type="button" className="edit-card-button" onClick={() => startEdit(assignment)} disabled={Boolean(editor)}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 13.5V16h2.5l7.4-7.4-2.5-2.5L4 13.5Zm9.9-9.9 2.5 2.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>Edit
        </button>
        <button type="button" className="edit-card-button delete-card-button" onClick={() => deleteCar(assignment)} disabled={Boolean(editor) || saving}>
          <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 6h10M8 6V4.5h4V6m-6 0 .7 9.5h6.6L14 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>Delete
        </button>
      </footer>)}
    </article>;
  }

  return <div className="admin-page">
    {viewOnly && <Link className="preview-back" to="/admin/outings">← Back</Link>}
    <div className="admin-page-heading"><div><span className="eyebrow">{viewOnly ? "VIEW" : "OUTING SETUP"}</span><h1>{viewOnly ? (outing?.name || "Outing") : "Outing preview"}</h1><p>See every car for an outing with its captain and passengers. Edit a car to move passengers to another car or add several employees at once.</p></div>
      <button className="refresh-button" onClick={loadData} disabled={loading}>↻ Refresh</button></div>
    {notice && <div className="notice notice-success admin-notice" role="status">{notice}<button onClick={() => setNotice("")}>×</button></div>}
    {error && <div className="notice notice-error admin-error" role="alert">{error}</div>}

    <section className="admin-panel preview-picker">
      <div className="field"><span>Select outing</span>
        <SearchSelect value={outingId} onChange={chooseOuting} placeholder={loading ? "Loading outings…" : "Select an outing to preview"} disabled={loading && !outings.length}
          options={outings.filter((row) => !["completed", "cancelled"].includes(row.status) || String(row.id) === outingId).map((row) => ({ value: row.id, label: row.name, hint: `${row.date} · ${row.status}` }))} searchPlaceholder="Search outings…" emptyText="No outings found" />
      </div>
      {outing && <div className="preview-stats">
        <div><small>Date</small><strong>{outing.date}</strong></div>
        {(outing.departure_location || outing.destination) && <div><small>Route</small><strong>{[outing.departure_location, outing.destination].filter(Boolean).join(" → ")}</strong></div>}
        <div><small>Cars</small><strong>{outingCars.length}</strong></div>
        <div><small>People</small><strong>{outingPassengers.length + outingCars.length} <span>/ {totalSeats + outingCars.length} seats</span></strong></div>
        <div><small>Coming</small><strong>{comingIds.size || "Not set"}</strong></div>
        <span className={`admin-status admin-status-${outing.status}`}>{outing.status}</span>
      </div>}
      {outing && !comingIds.size && <p className="coming-note">No one is ticked as coming yet, so everyone is offered. <a href="/admin/outings">Tick who is coming</a></p>}
    </section>

    {!outing ? <div className="preview-empty"><div className="preview-empty-icon">🚗</div><strong>Choose an outing above</strong><span>Each car will appear as a card with its captain and passengers.</span></div>
      : <>
          {closed && <p className="preview-locked">{CLOSED.includes(outing.status) ? `This outing is ${outing.status}, so cars can't be edited.` : "View only. To change cars, open Outing preview from the menu."}</p>}
          {!outingCars.length && closed && <div className="preview-empty"><strong>No cars were assigned to this outing</strong></div>}
          {(outingCars.length > 0 || !closed) && <div className="preview-grid">{outingCars.map(renderCard)}{!closed && renderAddCard()}</div>}
          {unassignedEmployees.length > 0 && !closed && <section className="admin-panel unassigned-panel">
            <div className="admin-panel-head"><div><span className="eyebrow">{unassignedEmployees.length} NOT IN ANY CAR</span><h2>{comingIds.size ? "Coming, but not in a car yet" : "Unassigned employees"}</h2></div></div>
            <div className="unassigned-chips">{unassignedEmployees.map((employee) => <span key={employee.id} className="chip">{fullName(employee)}<small>{employee.employee_id}</small></span>)}</div>
          </section>}
        </>}
  </div>;
}
