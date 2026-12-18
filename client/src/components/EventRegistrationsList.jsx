import { useCallback, useEffect, useState } from 'react';
import api from '../api/client';

export default function EventRegistrationsList() {
  const [events, setEvents] = useState([]);
  const [sel, setSel] = useState('');
  const [regs, setRegs] = useState([]);
  const [loading, setLoading] = useState(false);
  const loadEvents = useCallback(async () => {
    try {
      const res = await api.get('/events');
      setEvents(res.data.events || []);
      if (res.data.events?.[0]?._id) setSel(res.data.events[0]._id);
    } catch (e) {}
  }, []);
  const loadRegs = useCallback(async () => {
    if (!sel) return;
    setLoading(true);
    try {
      const res = await api.get('/event-registrations', { params: { eventId: sel } });
      setRegs(res.data.registrations || []);
    } catch (e) {} finally {
      setLoading(false);
    }
  }, [sel]);
  useEffect(() => { loadEvents(); }, [loadEvents]);
  useEffect(() => { loadRegs(); }, [loadRegs]);
  const grouped = regs.reduce((acc, r) => {
    const k = r.subProgramName || 'Others';
    acc[k] = acc[k] || [];
    acc[k].push(r);
    return acc;
  }, {});
  return (
    <div className="space-y-4">
      <select className="input" value={sel} onChange={(e) => setSel(e.target.value)}>
        {events.map((ev) => <option key={ev._id} value={ev._id}>{ev.name}</option>)}
      </select>
      {loading ? <p>Loading...</p> : Object.entries(grouped).map(([k, list]) => (
        <div key={k} className="rounded-xl border p-3">
          <h4 className="font-bold">{k} ({list.length})</h4>
          <table className="w-full mt-2 text-sm">
            <thead><tr><th>Chest</th><th>Member ID</th><th>Participant</th><th>Contact</th><th>Type</th><th>Lead/Details</th></tr></thead>
            <tbody>
              {list.map((r) => (
                <tr key={r._id}><td>{r.chestNumber}</td><td>{r.membershipId}</td><td>{r.participantName}</td><td>{r.contactNumber}</td><td>{r.isGroup ? 'Group' : 'Solo'}</td><td>{r.isGroup ? r.leadName : '-'}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
