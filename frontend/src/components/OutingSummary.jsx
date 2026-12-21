import { useEffect, useState } from "react";
import { apiRequest } from "../api/client.js";

const nameOf = (person) => (person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || person.username || person.employee_id || "—" : "—");
const longDate = (value) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "");
const time = (value) => (value ? new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "");

/** A simple, read-only summary of one outing: what it is, which cars, who drives, who rides and from where. */
export default function OutingSummary({ outing, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    Promise.all([apiRequest("/assignments/vehicle/"), apiRequest("/assignments/passenger/"), apiRequest("/vehicles/"),
      apiRequest("/drivers/"), apiRequest("/employees/")])
      .then(([cars, riders, vehicles, drivers, employees]) => { if (alive) setData({ cars, riders, vehicles, drivers, employees }); })
      .catch((requestError) => { if (alive) setError(requestError.message || "Could not load this outing."); });
    return () => { alive = false; };
  }, [outing.id]);

  const finished = outing.status === "completed";
  let body = <p className="os-muted">Loading…</p>;
  if (error) body = <p className="os-error">{error}</p>;
  else if (data) {
    const employeeById = new Map(data.employees.map((employee) => [employee.id, employee]));
    const employeeByEmail = new Map(data.employees.filter((employee) => employee.email).map((employee) => [employee.email.toLowerCase(), employee]));
    const vehicleById = new Map(data.vehicles.map((vehicle) => [vehicle.id, vehicle]));
    const driverById = new Map(data.drivers.map((driver) => [driver.id, driver]));
    const cars = data.cars.filter((car) => car.outing === outing.id).map((car) => {
      const driver = driverById.get(car.driver);
      const captain = driver?.email ? employeeByEmail.get(driver.email.toLowerCase()) : null;
      return {
        id: car.id, vehicle: vehicleById.get(car.vehicle), captain: captain ? nameOf(captain) : nameOf(driver), captainId: captain?.id,
        riders: data.riders.filter((rider) => rider.outing_vehicle === car.id)
          .map((rider) => ({ ...rider, person: employeeById.get(rider.employee) }))
          .sort((a, b) => (a.route_order || 99) - (b.route_order || 99) || nameOf(a.person).localeCompare(nameOf(b.person))),
      };
    }).sort((a, b) => (a.vehicle?.name || "").localeCompare(b.vehicle?.name || ""));
    const seated = new Set([...cars.map((car) => car.captainId), ...cars.flatMap((car) => car.riders.map((rider) => rider.employee))].filter(Boolean));
    const coming = (outing.attendees || []).map(Number);
    const notInCar = coming.filter((id) => !seated.has(id)).map((id) => employeeById.get(id)).filter(Boolean);
    const people = cars.reduce((sum, car) => sum + 1 + car.riders.length, 0);

    const seats = cars.reduce((sum, car) => sum + (car.vehicle?.seat_capacity || 5), 0);
    const pickedUp = cars.reduce((sum, car) => sum + car.riders.filter((rider) => rider.pickup_status === "picked_up").length, 0);
    const riderCount = people - cars.length;
    body = <>
      <p className="os-sentence">
        {cars.length ? <><b>{cars.length}</b> {cars.length === 1 ? "car" : "cars"} with <b>{people}</b> {people === 1 ? "person" : "people"} ({cars.length} {cars.length === 1 ? "captain" : "captains"}, {riderCount} {riderCount === 1 ? "passenger" : "passengers"}) using <b>{people}</b> of {seats} seats.</> : "No cars were set up for this outing."}
        {coming.length > 0 && <> <b>{coming.length}</b> marked coming.</>}
        {finished && riderCount > 0 && <> <b>{pickedUp}</b> of {riderCount} passengers were picked up.</>}
        {!finished && notInCar.length > 0 && <span className="os-warn"> {notInCar.length} not in a car yet.</span>}
      </p>

      {cars.length > 0 && <div className="os-table-wrap"><table className="os-table">
        <colgroup><col className="os-c-no" /><col className="os-c-name" /><col className="os-c-pickup" /><col className="os-c-time" /><col className="os-c-state" /></colgroup>
        <thead><tr><th>#</th><th>Person</th><th>Pickup point</th><th>Time</th><th>{finished ? "Picked up" : "Role"}</th></tr></thead>
        {cars.map((car) => <tbody key={car.id}>
          <tr className="os-car-row"><td colSpan={5}>
            <span className="os-car-name">{car.vehicle?.name || "Car"}</span>
            {car.vehicle?.plate_number && <span className="os-plate">{car.vehicle.plate_number}</span>}
            <span className="os-seats">{car.riders.length + 1} / {car.vehicle?.seat_capacity || 5} seats</span>
          </td></tr>
          <tr className="os-captain-row"><td className="os-no">–</td><td><b>{car.captain}</b></td><td className="os-dim">Drives the car</td><td className="os-dim">—</td>
            <td><span className="os-tag is-captain">Captain</span></td></tr>
          {car.riders.map((rider, index) => <tr key={rider.id}>
            <td className="os-no">{index + 1}</td>
            <td><b>{nameOf(rider.person)}</b>{rider.person?.employee_id && <small>{rider.person.employee_id}</small>}</td>
            <td className={rider.pickup_address ? "" : "os-dim"}>{rider.pickup_address || "Not set"}</td>
            <td className={rider.pickup_time ? "" : "os-dim"}>{rider.pickup_time ? time(rider.pickup_time) : "—"}</td>
            <td>{finished ? <span className={`os-tag ${rider.pickup_status === "picked_up" ? "is-yes" : "is-no"}`}>{rider.pickup_status === "picked_up" ? "Yes" : "No"}</span>
              : <span className="os-tag">Passenger</span>}</td>
          </tr>)}
          {!car.riders.length && <tr><td /><td colSpan={4} className="os-dim">No passengers</td></tr>}
        </tbody>)}
      </table></div>}

      {!finished && notInCar.length > 0 && <p className="os-left"><b>Not in a car yet:</b> {notInCar.map(nameOf).join(", ")}</p>}
    </>;
  }

  return <div className="os">
    <div className="os-head">
      <div>
        <h2>{outing.name} <span className={`admin-status admin-status-${outing.status}`}>{finished ? "Finished" : outing.status}</span></h2>
        <p><span>{longDate(outing.date)}</span>{outing.destination && <span>{outing.destination}</span>}</p>
      </div>
      <button type="button" className="panel-close" onClick={onClose} aria-label="Close">×</button>
    </div>
    {body}
  </div>;
}
