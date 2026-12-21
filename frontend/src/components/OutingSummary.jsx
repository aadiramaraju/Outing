import { useEffect, useState } from "react";
import { apiRequest } from "../api/client.js";

const nameOf = (person) => (person ? [person.first_name, person.last_name].filter(Boolean).join(" ") || person.username || person.employee_id || "—" : "—");
const longDate = (value) => (value ? new Date(`${value}T00:00:00`).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "");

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
    const riderCount = people - cars.length;
    const pickedUp = cars.reduce((sum, car) => sum + car.riders.filter((rider) => rider.pickup_status === "picked_up").length, 0);
    const facts = [
      ["Date", longDate(outing.date)],
      ["Destination", outing.destination || "—"],
      ["Cars", cars.length || "None"],
      ["People in cars", cars.length ? `${people} of ${seats} seats` : "—"],
      ["Coming", coming.length || "Not set"],
      finished ? ["Picked up", riderCount ? `${pickedUp} of ${riderCount}` : "—"] : ["Not in a car", notInCar.length],
    ];
    body = <>
      <div className="os-grid">{facts.map(([label, value]) => <div key={label} className={label === "Not in a car" && value ? "is-warn" : label === "Destination" ? "is-wide" : ""}>
        <small>{label}</small><strong>{value}</strong></div>)}</div>
      {cars.length > 0 && <div className="os-cars-brief"><small>Cars</small>
        <ul>{cars.map((car) => <li key={car.id}><b>🚐 {car.vehicle?.name || "Car"}</b><span>Captain {car.captain}</span><em>{car.riders.length + 1}/{car.vehicle?.seat_capacity || 5}</em></li>)}</ul>
      </div>}
    </>;
  }

  return <div className="os">
    <div className="os-head">
      <div>
        <h2>{outing.name} <span className={`admin-status admin-status-${outing.status}`}>{finished ? "Finished" : outing.status}</span></h2>
      </div>
      <button type="button" className="panel-close" onClick={onClose} aria-label="Close">×</button>
    </div>
    {body}
  </div>;
}
