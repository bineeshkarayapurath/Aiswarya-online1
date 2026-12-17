const mongoose = require('mongoose');

const PasswordResetRequestSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  // Denormalised for the admin list view (avoid extra joins and keep a record
  // even if the member record is later edited).
  fullName: { type: String, default: '' },
  membershipId: { type: String, default: '' },
  phoneNumber: { type: String, required: true, index: true },
  status: {
    type: String,
    enum: ['PENDING', 'RESOLVED', 'REJECTED'],
    default: 'PENDING',
    index: true,
  },
  requestedAt: { type: Date, default: Date.now },
  resolvedAt: { type: Date, default: null },
  resolvedBy: { type: String, default: '' },
  // Never store the temporary password. It is generated, hashed onto the user,
  // and returned to the admin once in the resolve response only.
  notes: { type: String, default: '' },
});

PasswordResetRequestSchema.index({ status: 1, requestedAt: -1 });

module.exports = mongoose.model('PasswordResetRequest', PasswordResetRequestSchema);
