import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../api/client';

export default function EventProgramManager() {
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [type, setType] = useState('single');
  const [name, setName] = useState('');
  const [regStart, setRegStart] = useState('');
  const [regEnd, setRegEnd] = useState('');
  const [progDate, setProgDate] = useState('');
  const [desc, setDesc] = useState('');
  const [targetAudience, setTargetAudience] = useState('General');
  const [targetGroups, setTargetGroups] = useState([]);
  const [subs, setSubs] = useState([{ name: '', isGroup: false }]);
  const GROUPS = ['Vanithavedi', 'Balavedi', 'Yuvatha', 'Women', 'Womens Forum', 'General'];

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get('/events');
      setEvents(res.data.events || []);
    } catch (e) {
      toast.error(e.response?.data?.message || 'Failed');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const addSub = () => setSubs((p) => [...p, { name: '', isGroup: false }]);
  const updSub = (i, k, v) => setSubs((p) => p.map((x, idx) => (idx === i ? { ...x, [k]: v } : x)));
  const remSub = (i) => setSubs((p) => p.filter((_, idx) => idx !== i));

  const submit = async (e) => {
    e.preventDefault();
    if (!name.trim()) return toast.error('Heading required');
    const vsubs = subs.filter((s) => s.name.trim());
    if (type === 'multi' && vsubs.length === 0) return toast.error('Add at least one sub-program');
    setCreating(true);
    try {
      await api.post('/events', {
        type,
        name: name.trim(),
        registrationStartDate: regStart || null,
        registrationEndDate: regEnd || null,
        programDate: progDate || null,
        description: desc.trim(),
        targetAudience: targetAudience.trim() || 'General',
        targetGroups,
        subPrograms: type === 'multi' ? vsubs.map((s) => ({ name: s.name.trim(), isGroup: !!s.isGroup })) : [],
      });
      setName(''); setRegStart(''); setRegEnd(''); setProgDate(''); setDesc(''); setTargetAudience('General'); setTargetGroups([]); setSubs([{ name: '', isGroup: false }]);
      toast.success('Created');
      load();
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed');
    } finally {
      setCreating(false);
    }
  };

  const toggle = async (id, open) => { try { await api.put(`/events/${id}/toggle`, { isRegistrationOpen: open }); load(); toast.success(open ? 'Enabled' : 'Disabled'); } catch (err) { toast.error(err.response?.data?.message || 'Failed'); } };
  const del = async (id) => { if (!window.confirm('Delete?')) return; try { await api.delete(`/events/${id}`); load(); toast.success('Deleted'); } catch (err) { toast.error(err.response?.data?.message || 'Failed'); } };

  return (
    <div className="space-y-4">
      <form onSubmit={submit} className="rounded-xl border bg-white p-4 space-y-3">
        <div>
          <label className="label">Type</label>
          <select className="input" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="single">Single Program</option>
            <option value="multi">Multi-Item / Group Program</option>
          </select>
        </div>
        <div>
          <label className="label">{type === 'multi' ? 'Main Event Heading *' : 'Program Heading / Title *'}</label>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          <div><label className="label">Registration Start Date</label><input type="date" className="input" value={regStart} onChange={(e) => setRegStart(e.target.value)} /></div>
          <div><label className="label">Registration Close Date</label><input type="date" className="input" value={regEnd} onChange={(e) => setRegEnd(e.target.value)} /></div>
          <div><label className="label">Program Date</label><input type="date" className="input" value={progDate} onChange={(e) => setProgDate(e.target.value)} /></div>
        </div>
        <div className="grid gap-3 md:grid-cols-2">
          <div><label className="label">Target Audience/Category</label><input className="input" value={targetAudience} onChange={(e) => setTargetAudience(e.target.value)} placeholder="e.g., General, Vanithavedi, Womens Forum" /></div>
          <div><label className="label">Target Groups</label>
            <div className="flex gap-2 flex-wrap mt-1">
              {GROUPS.map((g) => (
                <label key={g} className="flex items-center gap-1 border rounded px-2 py-1">
                  <input type="checkbox" checked={targetGroups.includes(g)} onChange={(e) => { if (e.target.checked) setTargetGroups((p) => [...p, g]); else setTargetGroups((p) => p.filter((x) => x !== g)); }} />
                  {g}
                </label>
              ))}
            </div>
          </div>
        </div>
        <div><label className="label">Description</label><textarea className="input min-h-[60px]" value={desc} onChange={(e) => setDesc(e.target.value)} /></div>
        {type === 'multi' && (
          <div>
            <label className="label">Sub-programs / Competitions</label>
            {subs.map((s, i) => (
              <div key={i} className="flex gap-2 mt-2">
                <input className="input flex-1" value={s.name} onChange={(e) => updSub(i, 'name', e.target.value)} />
                <label className="flex items-center gap-2"><input type="checkbox" checked={s.isGroup} onChange={(e) => updSub(i, 'isGroup', e.target.checked)} /> Group</label>
                {subs.length > 1 && <button type="button" onClick={() => remSub(i)}>Remove</button>}
              </div>
            ))}
            <button type="button" onClick={addSub} className="mt-2">Add Sub-program</button>
          </div>
        )}
        <button type="submit" disabled={creating} className="btn-primary">{creating ? 'Creating...' : 'Create'}</button>
      </form>
      <div className="rounded-xl border bg-white p-4">
        <h3 className="font-bold mb-2">Events ({events.length})</h3>
        {loading ? <p>Loading...</p> : events.map((ev) => (
          <div key={ev._id} className="border-b py-2">
            <div className="font-semibold">{ev.name} <span className="text-xs">({ev.type})</span></div>
            {ev.targetAudience && <div className="text-xs text-slate-600">Audience: {ev.targetAudience}</div>}
            <div className="flex gap-2 text-xs mt-1">
              <button onClick={() => toggle(ev._id, !ev.isRegistrationOpen)}>{ev.isRegistrationOpen ? 'Disable' : 'Enable'}</button>
              <button onClick={() => del(ev._id)}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
