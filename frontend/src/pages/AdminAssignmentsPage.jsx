import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "../api/client.js";
import SearchSelect from "../components/SearchSelect.jsx";
import PickupMapPicker from "../components/PickupMapPicker.jsx";
import "../assignments.css";

function localDateTime(value) {
  if (!value) return "";
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

function formatTime(value) {
  return value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—";
}

const fullName = (person) => person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || person.username || "—" : "—";
const CLOSED_STATUSES = ["cancelled", "completed"];
let rowKey = 0;
const newRow = () => ({ key: `new-${rowKey += 1}`, id: null, employee: "", pickup_address: "", pickup_time: "", pickup_latitude: null, pickup_longitude: null });
// Same coordinate as stored (6 decimals), so unchanged pins are not re-sent.
const coord = (value) => (value === null || value === undefined || value === "" ? null : Number(Number(value).toFixed(6)));

export default function AdminAssignmentsPage() {
  const [outings, setOutings] = useState([]);
  const [cars, setCars] = useState([]);
  const [drivers, setDrivers] = useState([]);
  const [employees, setEmployees] = useState([]);
  const [carAssignments, setCarAssignments] = useState([]);
  const [passengers, setPassengers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [panelOpen, setPanelOpen] = useState(false);
  const [outingId, setOutingId] = useState("");
  // editor: null, or { assignmentId, carId, driverId (employee id), rows, removed }
  const [editor, setEditor] = useState(null);
  const [pickerRow, setPickerRow] = useState(null); // index of the passenger row whose pickup is being pinned
  const [openRows, setOpenRows] = useState(() => new Set()); // phones: passenger rows opened with "Edit" (by row key)
  const toggleRow = (key) => setOpenRows((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const [tableOuting, setTableOuting] = useState("");
  const panelRef = useRef(null);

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
      setCarAssignments(assignmentRows);
      setPassengers(passengerRows);
    } catch (requestError) {
      setError(requestError.message || "Assignment information could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  const lookups = useMemo(() => {
    const driverById = new Map(drivers.map((driver) => [driver.id, driver]));
    const carById = new Map(cars.map((car) => [car.id, car]));
    const outingById = new Map(outings.map((outing) => [outing.id, outing]));
    const employeeById = new Map(employees.map((employee) => [employee.id, employee]));
    const employeeByEmail = new Map(employees.filter((employee) => employee.email).map((employee) => [employee.email.toLowerCase(), employee]));
    const passengersByAssignment = new Map();
    for (const passenger of passengers) {
      const group = passengersByAssignment.get(passenger.outing_vehicle) || [];
      group.push(passenger);
      passengersByAssignment.set(passenger.outing_vehicle, group);
    }
    for (const group of passengersByAssignment.values()) group.sort((a, b) => (a.pickup_time ? new Date(a.pickup_time) : Infinity) - (b.pickup_time ? new Date(b.pickup_time) : Infinity) || a.id - b.id);
    return { driverById, carById, outingById, employeeById, employeeByEmail, passengersByAssignment };
  }, [drivers, cars, outings, employees, passengers]);
  const { driverById, carById, outingById, employeeById, employeeByEmail, passengersByAssignment } = lookups;

  const driverEmployeeOf = (assignment) => {
    const driver = driverById.get(assignment.driver);
    return driver?.email ? employeeByEmail.get(driver.email.toLowerCase()) : undefined;
  };
  const driverNameOf = (assignment) => {
    const employee = driverEmployeeOf(assignment);
    return employee ? fullName(employee) : fullName(driverById.get(assignment.driver));
  };

  const selectedOuting = outingById.get(Number(outingId));
  const outingAssignments = carAssignments.filter((row) => String(row.outing) === outingId);
  const outingClosed = selectedOuting && CLOSED_STATUSES.includes(selectedOuting.status);

  // ---------- option lists for the editor ----------
  const otherAssignments = outingAssignments.filter((row) => row.id !== editor?.assignmentId);
  const busyDriverIds = new Set(otherAssignments.map((row) => String(driverEmployeeOf(row)?.id ?? "")));
  const busyPassengerIds = new Set(otherAssignments.flatMap((row) => (passengersByAssignment.get(row.id) || []).map((p) => String(p.employee))));
  const editorCar = editor && carById.get(Number(editor.carId));
  const seatTotal = editorCar?.seat_capacity || 5;
  const capacity = Math.max(seatTotal - 1, 0); // passengers: the driver takes one seat

  const outingOptions = outings.filter((outing) => !CLOSED_STATUSES.includes(outing.status)).map((outing) => ({
    value: outing.id, label: outing.name,
    hint: `${outing.date} · ${outing.status}`, disabled: CLOSED_STATUSES.includes(outing.status),
  }));
  // Only the cars chosen for this outing (all cars if none were chosen).
  const chosenCarIds = new Set((selectedOuting?.cars || []).map(Number));
  const carOptions = cars
    .filter((car) => (car.is_active && (!chosenCarIds.size || chosenCarIds.has(car.id)) && !otherAssignments.some((row) => row.vehicle === car.id)) || String(car.id) === editor?.carId)
    .map((car) => ({ value: car.id, label: car.name || car.registration_number, hint: `${car.seat_capacity} seats` }));
  const employeeHint = (employee) => [employee.employee_id, employee.department].filter(Boolean).join(" · ");
  // Only people ticked as coming to this outing (everyone, if the list hasn't been filled in).
  const comingIds = new Set((selectedOuting?.attendees || []).map(String));
  const isComing = (employee) => !comingIds.size || comingIds.has(String(employee.id));
  const driverOptions = employees
    .filter((employee) => String(employee.id) === editor?.driverId || isComing(employee))
    .filter((employee) => (employee.is_active || String(employee.id) === editor?.driverId)
      && !busyDriverIds.has(String(employee.id)) && !busyPassengerIds.has(String(employee.id))
      && !editor?.rows.some((row) => row.employee === String(employee.id)))
    .map((employee) => ({ value: employee.id, label: fullName(employee), hint: employeeHint(employee) }));
  const passengerOptions = (rowIndex) => employees
    .filter((employee) => {
      const id = String(employee.id);
      const current = editor.rows[rowIndex].employee === id;
      return current || (employee.is_active && isComing(employee) && id !== editor.driverId && !busyDriverIds.has(id) && !busyPassengerIds.has(id)
        && !editor.rows.some((row, index) => index !== rowIndex && row.employee === id));
    })
    .map((employee) => ({ value: employee.id, label: fullName(employee), hint: employeeHint(employee) }));

  // ---------- panel / editor actions ----------
  function scrollToPanel() {
    requestAnimationFrame(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  function openPanel(carId = "") {
    setPanelOpen(true);
    // The outing chosen at the top of the page is used straight away.
    setOutingId(tableOuting);
    setEditor(tableOuting ? { assignmentId: null, carId: carId ? String(carId) : "", driverId: "", rows: [newRow()], removed: [] } : null);
    setError("");
    setNotice("");
    scrollToPanel();
  }

  function closePanel() {
    setPanelOpen(false);
    setOutingId("");
    setEditor(null);
  }

  // Cancel/× on the car form: editing a listed car closes the whole panel; a new car goes back to the outing.
  function closeEditor() {
    if (editor?.assignmentId) closePanel(); else setEditor(null);
  }

  function chooseOuting(value) {
    setOutingId(value);
    setTableOuting(value);
    const outing = outingById.get(Number(value));
    const hasAssignments = carAssignments.some((row) => String(row.outing) === value);
    setEditor(hasAssignments ? null : { assignmentId: null, carId: "", driverId: "", rows: [newRow()], removed: [] });
  }

  function startNewCar() {
    setEditor({ assignmentId: null, carId: "", driverId: "", rows: [newRow()], removed: [] });
    setError("");
  }

  function startEdit(assignment) {
    const rows = (passengersByAssignment.get(assignment.id) || []).map((passenger) => ({
      key: `p-${passenger.id}`, id: passenger.id, employee: String(passenger.employee),
      pickup_address: passenger.pickup_address || "", pickup_time: localDateTime(passenger.pickup_time),
      pickup_latitude: coord(passenger.pickup_latitude), pickup_longitude: coord(passenger.pickup_longitude),
    }));
    setPanelOpen(true);
    setOutingId(String(assignment.outing));
    setOpenRows(new Set());
    setEditor({ assignmentId: assignment.id, carId: String(assignment.vehicle), driverId: String(driverEmployeeOf(assignment)?.id ?? ""), rows, removed: [] });
    setError("");
    setNotice("");
    scrollToPanel();
  }

  const updateEditor = (patch) => setEditor((current) => ({ ...current, ...patch }));
  const updateRow = (index, key, value) => setEditor((current) => ({
    ...current, rows: current.rows.map((row, rowIndex) => rowIndex === index ? { ...row, [key]: value } : row),
  }));
  const addRow = () => setEditor((current) => ({ ...current, rows: [...current.rows, newRow()] }));
  const removeRow = (index) => setEditor((current) => {
    const row = current.rows[index];
    return { ...current, rows: current.rows.filter((_, rowIndex) => rowIndex !== index), removed: row.id ? [...current.removed, row.id] : current.removed };
  });

  const rowsIncomplete = editor?.rows.some((row) => !row.employee);
  const canSave = editor && !saving && editor.carId && editor.driverId && !rowsIncomplete && editor.rows.length <= capacity;
  const showErrors = Boolean(editor?.showErrors);
  const missing = (value) => showErrors && !String(value ?? "").trim();

  function validationMessage() {
    if (!editor.carId) return "Choose a car.";
    if (!editor.driverId) return "Choose the captain of this car.";
    const problems = [];
    editor.rows.forEach((row, index) => {
      if (!row.employee) problems.push(`choose an employee for passenger ${index + 1}`);
    });
    if (problems.length) return `Almost there: ${problems.join("; ")}.`;
    if (editor.rows.length > capacity) return `This car has ${seatTotal} seats: the captain and ${capacity} passenger${capacity === 1 ? "" : "s"}.`;
    return "";
  }

  async function saveEditor(event) {
    event.preventDefault();
    if (saving) return;
    if (!canSave) {
      updateEditor({ showErrors: true });
      setError(validationMessage());
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const drivingEmployee = employeeById.get(Number(editor.driverId));
      if (!drivingEmployee) throw new Error("Choose the captain of this car.");
      if (!drivingEmployee.is_driver) {
        await apiRequest(`/employees/${drivingEmployee.id}/`, { method: "PATCH", body: JSON.stringify({ is_driver: true }) });
      }
      const currentDrivers = await apiRequest("/drivers/");
      const linkedDriver = currentDrivers.find((driver) => driver.email?.toLowerCase() === drivingEmployee.email?.toLowerCase());
      if (!linkedDriver) throw new Error("Captain access could not be turned on for the selected employee.");

      let assignment = carAssignments.find((row) => row.id === editor.assignmentId);
      if (!assignment) {
        assignment = await apiRequest("/assignments/vehicle/", {
          method: "POST", body: JSON.stringify({ outing: Number(outingId), vehicle: Number(editor.carId), driver: linkedDriver.id }),
        });
      } else if (assignment.driver !== linkedDriver.id || String(assignment.vehicle) !== editor.carId) {
        assignment = await apiRequest(`/assignments/vehicle/${assignment.id}/`, {
          method: "PATCH", body: JSON.stringify({ driver: linkedDriver.id, vehicle: Number(editor.carId) }),
        });
      }

      for (const id of editor.removed) {
        await apiRequest(`/assignments/passenger/${id}/`, { method: "DELETE" });
      }
      const originals = new Map(passengers.map((passenger) => [passenger.id, passenger]));
      for (const row of editor.rows) {
        const payload = {
          employee: Number(row.employee), pickup_address: row.pickup_address.trim(), pickup_time: row.pickup_time ? new Date(row.pickup_time).toISOString() : null,
          pickup_latitude: coord(row.pickup_latitude), pickup_longitude: coord(row.pickup_longitude),
        };
        if (row.id) {
          const original = originals.get(row.id);
          const changes = {};
          if (String(original?.employee) !== row.employee) changes.employee = payload.employee;
          if ((original?.pickup_address || "") !== payload.pickup_address) changes.pickup_address = payload.pickup_address;
          if (localDateTime(original?.pickup_time) !== row.pickup_time) changes.pickup_time = payload.pickup_time;
          if (coord(original?.pickup_latitude) !== payload.pickup_latitude || coord(original?.pickup_longitude) !== payload.pickup_longitude) {
            changes.pickup_latitude = payload.pickup_latitude;
            changes.pickup_longitude = payload.pickup_longitude;
          }
          if (Object.keys(changes).length) {
            await apiRequest(`/assignments/passenger/${row.id}/`, { method: "PATCH", body: JSON.stringify(changes) });
          }
        } else {
          await apiRequest("/assignments/passenger/", { method: "POST", body: JSON.stringify({ outing_vehicle: assignment.id, ...payload }) });
        }
      }

      const carName = carById.get(Number(editor.carId))?.name || "Car";
      setNotice(editor.assignmentId
        ? `${carName} updated: ${fullName(drivingEmployee)} as captain, ${editor.rows.length} passenger${editor.rows.length === 1 ? "" : "s"}.`
        : `${carName} assigned with ${fullName(drivingEmployee)} as captain and ${editor.rows.length} passenger${editor.rows.length === 1 ? "" : "s"}.`);
      closePanel();
      await loadData();
    } catch (requestError) {
      setError(requestError.message || "Assignments could not be saved. Check the list for any rows already saved.");
      await loadData();
    } finally {
      setSaving(false);
    }
  }

  async function removeAssignment(assignment) {
    const carName = carById.get(assignment.vehicle)?.name || "this car";
    const count = (passengersByAssignment.get(assignment.id) || []).length;
    if (!window.confirm(`Remove ${carName} from this outing?${count ? ` Its ${count} passenger assignment${count === 1 ? "" : "s"} will also be removed.` : ""}`)) return;
    setError("");
    setNotice("");
    try {
      await apiRequest(`/assignments/vehicle/${assignment.id}/`, { method: "DELETE" });
      if (editor?.assignmentId === assignment.id) setEditor(null);
      setNotice(`${carName} removed from the outing.`);
      await loadData();
    } catch (requestError) {
      setError(requestError.message || "This car assignment could not be removed.");
    }
  }

  // ---------- render helpers ----------
  const tableAssignments = carAssignments.filter((row) => String(row.outing) === tableOuting);
  const pageOuting = outingById.get(Number(tableOuting));
  // The outing's chosen cars (or, if none were chosen, the cars already on it), each assigned or still free.
  const pageCars = pageOuting ? [...new Set([...(pageOuting.cars || []).map(Number), ...tableAssignments.map((row) => row.vehicle)])]
    .map((id) => ({ car: carById.get(id), assignment: tableAssignments.find((row) => row.vehicle === id) })).filter((row) => row.car)
    .sort((a, b) => (a.car.name || "").localeCompare(b.car.name || "")) : [];
  // The overview groups cars under their outing, newest outing first.
  const boardGroups = [...new Set(tableAssignments.map((row) => row.outing))]
    .map((id) => ({ outing: outingById.get(id), assignments: tableAssignments.filter((row) => row.outing === id) }))
    .sort((a, b) => String(b.outing?.date || "").localeCompare(String(a.outing?.date || "")));
  // Finished (completed) and cancelled outings are not offered; they are listed under Outings → Finished trips.
  const pageOutingOptions = outings.filter((outing) => !CLOSED_STATUSES.includes(outing.status)).sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")))
    .map((outing) => ({ value: String(outing.id), label: outing.name, hint: `${outing.date} · ${outing.status}` }));

  function renderEditor() {
    const editing = Boolean(editor.assignmentId);
    const seatsUsed = editor.rows.length;
    const carLabel = carById.get(Number(editor.carId))?.name || "this car";
    return <form className={`car-editor${editing ? " car-editor-editing" : ""}`} onSubmit={saveEditor}>
      <div className="car-editor-banner">
        <span className="car-editor-icon" aria-hidden="true">{editing ? "✏️" : "🚗"}</span>
        <div className="car-editor-banner-text">
          <span className="car-editor-kicker">{editing ? "You are editing" : "New car for"} · {selectedOuting?.name}</span>
          <h3>{editing ? carLabel : "Assign a car"}</h3>
          <p>{editing
            ? "Change the car or captain, add or remove passengers, or set their pickup points. Nothing is saved until you press Save changes."
            : "Choose a car and its captain, then add the passengers and their pickup points."}</p>
        </div>
        <button type="button" className="panel-close" onClick={closeEditor} aria-label="Close car editor" title="Close without saving">×</button>
      </div>
      <div className="car-editor-section"><span className="car-editor-step">1</span><strong>Car and captain</strong></div>
      <div className="car-editor-grid">
        <div className="field"><span>Car <b>*</b></span>
          <SearchSelect value={editor.carId} onChange={(value) => updateEditor({ carId: value })} options={carOptions} invalid={missing(editor.carId)}
            placeholder="Choose a car" searchPlaceholder="Search cars…" emptyText="No free cars for this outing" />
        </div>
        <div className="field"><span>Captain of this car <b>*</b></span>
          <SearchSelect value={editor.driverId} onChange={(value) => updateEditor({ driverId: value })} options={driverOptions} invalid={missing(editor.driverId)}
            placeholder="Choose the captain" searchPlaceholder="Search by name or ID…" emptyText="No available employees" />
        </div>
      </div>

      <div className="passenger-block">
        <div className="passenger-block-head">
          <div className="car-editor-section"><span className="car-editor-step">2</span><strong>Passengers and pickup points</strong></div>
          <span className={`seat-pill${seatsUsed >= capacity ? " seat-pill-full" : ""}`}>{seatsUsed + 1} / {seatTotal} seats</span>
        </div>
        {!editor.rows.length && <p className="passenger-empty">No passengers yet. You can save the car and captain alone, or add passengers.</p>}
        {editor.rows.map((row, index) => {
          const pinned = row.pickup_latitude != null;
          // On phones a saved passenger shows as one summary line; new or incomplete ones start open.
          const open = openRows.has(row.key) || !row.id || !row.employee;
          const person = employees.find((item) => String(item.id) === row.employee);
          return <div className={`passenger-row pr${open ? " pr-open" : ""}`} key={row.key}>
            <div className="pr-summary">
              <span className="pr-index">{index + 1}</span>
              <div className="pr-summary-text">
                <strong>{fullName(person)}{person?.employee_id && <small>{person.employee_id}</small>}</strong>
                {row.pickup_address || pinned
                  ? <span className="pr-summary-pickup">📍 {row.pickup_address || "Pinned on map"}{pinned && <em className="pr-pinned">On map</em>}</span>
                  : <span className="pr-summary-pickup pr-summary-missing">No pickup point yet</span>}
                {row.pickup_time && <span className="pr-summary-time">🕒 {formatTime(row.pickup_time)}</span>}
              </div>
              <button type="button" className="pr-toggle" onClick={() => toggleRow(row.key)}>Edit</button>
            </div>
            <div className="pr-head">
              <span className="pr-index">{index + 1}</span>
              <div className="field pr-employee"><span>Employee <b>*</b></span>
                <SearchSelect value={row.employee} onChange={(value) => updateRow(index, "employee", value)} options={passengerOptions(index)} invalid={missing(row.employee)}
                  placeholder="Choose an employee" searchPlaceholder="Search by name or ID…" emptyText="No available employees" />
              </div>
              <button type="button" className="icon-button pr-remove" onClick={() => removeRow(index)} aria-label={`Remove passenger ${index + 1}`} title="Remove passenger">
                <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 6h10M8 6V4.5h4V6m-6 0 .7 9.5h6.6L14 6" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </button>
            </div>
            <div className="pr-body">
              <div className="field pr-pickup">
                <span>Pickup point <i>(optional)</i>{pinned && <em className="pr-pinned">On map</em>}</span>
                <div className="pr-pickup-line">
                  <input value={row.pickup_address} onChange={(event) => updateRow(index, "pickup_address", event.target.value)} placeholder="Area, street, landmark" title={row.pickup_address} />
                  <button type="button" className={`pr-map${pinned ? " is-set" : ""}`} onClick={() => setPickerRow(index)}>
                    <span aria-hidden="true">📍</span>{pinned ? "Change" : "Pick on map"}</button>
                </div>
              </div>
              <label className="field pr-time"><span>Pickup time <i>(optional)</i></span>
                <input type="datetime-local" value={row.pickup_time} onChange={(event) => updateRow(index, "pickup_time", event.target.value)} />
              </label>
            </div>
            {row.employee && <button type="button" className="pr-done" onClick={() => toggleRow(row.key)}>Done</button>}
          </div>;
        })}
        {pickerRow !== null && editor.rows[pickerRow] && <PickupMapPicker
          title={`Pickup for ${fullName(employees.find((item) => String(item.id) === editor.rows[pickerRow].employee)) === "—" ? `passenger ${pickerRow + 1}` : fullName(employees.find((item) => String(item.id) === editor.rows[pickerRow].employee))}`}
          initial={{ latitude: editor.rows[pickerRow].pickup_latitude, longitude: editor.rows[pickerRow].pickup_longitude, address: editor.rows[pickerRow].pickup_address }}
          onClose={() => setPickerRow(null)}
          onPick={(picked) => {
            const index = pickerRow;
            setEditor((current) => ({ ...current, rows: current.rows.map((row, rowIndex) => rowIndex !== index ? row : picked
              ? { ...row, pickup_latitude: picked.latitude, pickup_longitude: picked.longitude, pickup_address: picked.address || row.pickup_address }
              : { ...row, pickup_latitude: null, pickup_longitude: null }) }));
            setPickerRow(null);
          }} />}
        <button type="button" className="add-passenger" disabled={seatsUsed >= capacity} onClick={addRow}>
          + {seatsUsed >= capacity ? "Car is full" : editor.rows.length ? "Add another passenger" : "Add a passenger"}
        </button>
      </div>

      <div className="car-editor-actions">
        {showErrors && !canSave && <span className="car-editor-hint">{validationMessage()}</span>}
        <button type="button" className="secondary-button" onClick={closeEditor}>Cancel</button>
        <button className="admin-primary-link" disabled={saving}>{saving ? "Saving…" : editing ? "Save changes" : "Assign car"}</button>
      </div>
    </form>;
  }

  return <div className="admin-page">
    <div className="admin-page-heading"><div><span className="eyebrow">OUTING SETUP</span><h1>Assignments</h1><p>Assign cars, captains and passengers with their pickup points for each outing.</p></div>
      <div className="heading-actions">
        <button className="refresh-button" onClick={loadData} disabled={loading}>↻ Refresh</button>
        {!panelOpen && tableOuting && <button className="admin-primary-link" onClick={() => openPanel()} disabled={loading}>+ Assign car</button>}
      </div>
    </div>
    {notice && <div className="notice notice-success admin-notice" role="status">{notice}<button onClick={() => setNotice("")}>×</button></div>}
    {error && <div className="notice notice-error admin-error" role="alert">{error}</div>}

    {loading && !outings.length ? <section className="admin-panel"><div className="admin-table-empty">Loading assignment information…</div></section> : <>
      {!outings.length && <section className="admin-panel"><div className="admin-table-empty">Create an outing before assigning employees. <a href="/admin/outings">Go to outings</a></div></section>}

      {outings.length > 0 && <section className="admin-panel ao-pick">
        <div className="ao-pick-row"><span className="ao-pick-label">Outing</span>
          <SearchSelect value={tableOuting} onChange={(value) => { setTableOuting(value); closePanel(); }} options={pageOutingOptions}
            placeholder="Select the outing to assign" searchPlaceholder="Search outings…" emptyText="No outings found" /></div>
        {!pageOuting ? <p className="ao-pick-note">Select an outing to see its cars and assign captains and passengers.</p> : <>
          <p className="ao-pick-note">{pageOuting.date}{pageOuting.destination ? ` · ${pageOuting.destination}` : ""} · {(pageOuting.attendees || []).length || "No one"} coming
            {!(pageOuting.cars || []).length && " · No cars chosen yet, so every car is offered."} <a href="/admin/outings">Change cars or who is coming</a></p>
          {pageCars.length > 0 && <ul className="ao-cars">{pageCars.map(({ car, assignment }) => {
            const riders = assignment ? (passengersByAssignment.get(assignment.id) || []).length : 0;
            const closed = CLOSED_STATUSES.includes(pageOuting.status);
            return <li key={car.id}><button type="button" className={assignment ? "is-assigned" : ""} disabled={closed}
              onClick={() => assignment ? startEdit(assignment) : openPanel(car.id)}>
              <b>🚐 {car.name}</b>
              <small>{assignment ? `Captain: ${driverNameOf(assignment)}` : "Not assigned yet"}</small>
              <i>{assignment ? `${riders + 1}/${car.seat_capacity}` : "+ Assign"}</i></button></li>;
          })}</ul>}
        </>}
      </section>}

      {panelOpen && <section className="admin-panel assign-panel" ref={panelRef}>
        <div className="admin-panel-head">
          <div><span className="eyebrow">CAR AND PASSENGERS</span><h2>{editor?.assignmentId ? "Edit car assignment" : "Assign employees to a car"}</h2></div>
          <button className="panel-close" onClick={closePanel} aria-label="Close">×</button>
        </div>
        {editor?.assignmentId ? <div className="assign-body assign-body-edit">{renderEditor()}</div> : <div className="assign-body">
          <div className="assign-step">
            <span className="step-number">1</span>
            <div className="field outing-field"><span>Outing</span>
              <SearchSelect value={outingId} onChange={chooseOuting} options={outingOptions}
                placeholder="Select an outing to continue" searchPlaceholder="Search outings…" emptyText="No outings found" />
            </div>
          </div>

          {selectedOuting && <div className="assign-step assign-step-wide">
            <span className="step-number">2</span>
            <div className="assign-step-content">
              <div className="outing-summary">
                <div><strong>{selectedOuting.name}</strong>{(selectedOuting.departure_location || selectedOuting.destination) && <small>{[selectedOuting.departure_location, selectedOuting.destination].filter(Boolean).join(" → ")}</small>}</div>
                <div><small>Date</small><strong>{selectedOuting.date}</strong></div>
                <span className={`admin-status admin-status-${selectedOuting.status}`}>{selectedOuting.status}</span>
              </div>
              <p className="coming-note">{comingIds.size ? <>Only the <b>{comingIds.size} people coming</b> to this outing are offered.</> : "Everyone is offered: no one has been ticked as coming yet."}{" "}
                <a href="/admin/outings">Change who is coming</a></p>
              {outingClosed && <p className="passenger-empty">This outing is {selectedOuting.status}; assignments can no longer be changed.</p>}
              {!outingClosed && (editor ? renderEditor() : <button type="button" className="add-car-button" onClick={startNewCar}
                disabled={!cars.some((car) => car.is_active && !outingAssignments.some((row) => row.vehicle === car.id))}>
                + {outingAssignments.length ? "Assign another car" : "Assign a car"}
              </button>)}
            </div>
          </div>}
        </div>}
      </section>}

      {pageOuting && <section className="admin-panel at-panel">
        <div className="admin-panel-head">
          <div><span className="eyebrow">{tableAssignments.length} CAR ASSIGNMENT{tableAssignments.length === 1 ? "" : "S"}</span><h2>Employees and pickup points</h2></div>
        </div>
        {!tableAssignments.length ? <div className="admin-table-empty">No employees have been assigned yet.</div> : <div className="admin-table-wrap at-wrap"><table className="at-table">
          <thead><tr><th>Outing</th><th>Car</th><th>Employee</th><th>Pickup point</th><th>Pickup time</th><th className="at-actions-head">Actions</th></tr></thead>
          {tableAssignments.map((assignment) => {
            const list = passengersByAssignment.get(assignment.id) || [];
            const span = list.length + 1; // the driver's row, then each passenger
            const outing = outingById.get(assignment.outing);
            const car = carById.get(assignment.vehicle);
            const closed = outing && CLOSED_STATUSES.includes(outing.status);
            const driverId = driverEmployeeOf(assignment)?.employee_id;
            const groupCells = <>
              <td rowSpan={span} className="at-outing"><strong>{outing?.name || "—"}</strong>{outing?.date && <small>{outing.date}</small>}</td>
              <td rowSpan={span} className="at-car"><strong>{car?.name || "—"}</strong>
                <small>{[car?.registration_number?.startsWith("CAR-") ? "" : car?.registration_number, `${list.length + 1}/${car?.seat_capacity || "?"} seats`].filter(Boolean).join(" · ")}</small></td>
            </>;
            const actionCell = <td rowSpan={span} className="at-actions">{closed ? <span className="at-locked">Locked</span> : <div>
              <button type="button" onClick={() => startEdit(assignment)}>Edit</button>
              <button type="button" className="at-danger" onClick={() => removeAssignment(assignment)}>Remove</button>
            </div>}</td>;
            // One <tbody> per car keeps its rows together (and lets phones show it as one block).
            return <tbody key={assignment.id} className="at-group">
              <tr className="at-driver-row">
                {groupCells}
                <td className="at-employee"><strong>{driverNameOf(assignment)}<span className="at-driver-tag">Captain</span></strong>{driverId && <small>{driverId}</small>}</td>
                <td className="at-pickup">{!list.length && <span className="at-none">No passengers yet</span>}</td>
                <td className="at-time" />
                {actionCell}
              </tr>
              {list.map((passenger) => {
                  const employee = employeeById.get(passenger.employee);
                  const pinned = passenger.pickup_latitude != null && passenger.pickup_latitude !== "";
                  return <tr key={passenger.id}>
                    <td className="at-employee"><strong>{fullName(employee)}</strong>{employee?.employee_id && <small>{employee.employee_id}</small>}</td>
                    <td className="at-pickup">{passenger.pickup_address || pinned
                      ? <span title={passenger.pickup_address || "Pinned on map"}><span className="at-address">{passenger.pickup_address || "Pinned on map"}</span>{pinned && <em>Map</em>}</span>
                      : <span className="at-missing">Not set</span>}</td>
                    <td className="at-time">{passenger.pickup_time ? formatTime(passenger.pickup_time) : <span className="at-dash">—</span>}</td>
                  </tr>;
                })}
            </tbody>;
          })}
        </table></div>}
        {/* Phones: the same data as cards (the table is hidden there). */}
        {tableAssignments.length > 0 && <div className="ab-board">
          {boardGroups.map(({ outing, assignments }) => {
            const closed = outing && CLOSED_STATUSES.includes(outing.status);
            const riders = assignments.flatMap((assignment) => passengersByAssignment.get(assignment.id) || []);
            const missing = riders.filter((passenger) => !passenger.pickup_address && !passenger.pickup_latitude).length;
            return <section className="ab-outing" key={outing?.id ?? "none"}>
              <header className="ab-outing-head">
                <div>
                  <h3>{outing?.name || "Outing"}</h3>
                  <small>{[outing?.date, `${assignments.length} car${assignments.length === 1 ? "" : "s"}`, `${riders.length} passenger${riders.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}</small>
                </div>
                <div className="ab-outing-tags">
                  {missing > 0 && <span className="ab-chip ab-chip-warn">{missing} without pickup point</span>}
                  {outing && <span className={`admin-status admin-status-${outing.status}`}>{outing.status}</span>}
                </div>
              </header>
              <div className="ab-grid">{assignments.map((assignment) => {
                const list = passengersByAssignment.get(assignment.id) || [];
                const car = carById.get(assignment.vehicle);
                const driverId = driverEmployeeOf(assignment)?.employee_id;
                const seats = car?.seat_capacity ? `${list.length + 1}/${car.seat_capacity} seats` : `${list.length} passenger${list.length === 1 ? "" : "s"}`;
                return <article className="ab-card" key={assignment.id}>
                  <header className="ab-card-head">
                    <span className="ab-car-icon" aria-hidden="true">🚗</span>
                    <div className="ab-card-title">
                      <h4>{car?.name || "Car"}</h4>
                      <small>{[car?.registration_number?.startsWith("CAR-") ? "" : car?.registration_number, seats].filter(Boolean).join(" · ")}</small>
                    </div>
                    {closed ? <span className="ab-chip">Locked</span> : <div className="ab-actions">
                      <button type="button" onClick={() => startEdit(assignment)}>Edit</button>
                      <button type="button" className="ab-danger" onClick={() => removeAssignment(assignment)}>Remove</button>
                    </div>}
                  </header>
                  <ol className="ab-list">
                    <li className="ab-driver-item">
                      <span className="ab-avatar ab-avatar-driver" aria-hidden="true">{driverNameOf(assignment).split(" ").map((part) => part[0]).filter(Boolean).slice(0, 2).join("").toUpperCase() || "?"}</span>
                      <div className="ab-person">
                        <div className="ab-name"><strong>{driverNameOf(assignment)}</strong>{driverId && <small>{driverId}</small>}<span className="at-driver-tag">Captain</span></div>
                        {!list.length && <span className="ab-pickup ab-pickup-none">No passengers yet. Use Edit to add employees.</span>}
                      </div>
                    </li>
                    {list.map((passenger) => {
                      const employee = employeeById.get(passenger.employee);
                      const name = fullName(employee);
                      const initials = name.split(" ").map((part) => part[0]).filter(Boolean).slice(0, 2).join("").toUpperCase();
                      const pinned = passenger.pickup_latitude != null && passenger.pickup_latitude !== "";
                      return <li key={passenger.id}>
                        <span className="ab-avatar" aria-hidden="true">{initials || "?"}</span>
                        <div className="ab-person">
                          <div className="ab-name"><strong>{name}</strong>{employee?.employee_id && <small>{employee.employee_id}</small>}</div>
                          {passenger.pickup_address || pinned
                            ? <span className="ab-pickup" title={passenger.pickup_address || "Pinned on map"}><span aria-hidden="true">📍</span>{passenger.pickup_address || "Pinned on map"}{pinned && <em>on map</em>}</span>
                            : <span className="ab-pickup ab-pickup-missing">No pickup point yet</span>}
                        </div>
                        {passenger.pickup_time && <time className="ab-time">{formatTime(passenger.pickup_time)}</time>}
                      </li>;
                    })}
                  </ol>
                </article>;
              })}</div>
            </section>;
          })}
        </div>}
      </section>}
    </>}
  </div>;
}
