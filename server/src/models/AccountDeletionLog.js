const mongoose = require('mongoose');

const AccountDeletionLogSchema = new mongoose.Schema(
  {
    targetType: { type: String, enum: ['Account', 'AccountTransfer'], required: true },
    targetId: { type: mongoose.Schema.Types.ObjectId, required: true },
    original: { type: mongoose.Schema.Types.Mixed },
    reason: { type: String, required: true, trim: true },
    deletedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      membershipId: { type: String, default: '' },
      fullName: { type: String, default: '' },
      role: { type: String, default: '' },
      designation: { type: String, default: '' },
    },
  },
  { timestamps: true }
);

AccountDeletionLogSchema.index({ targetType: 1, targetId: 1 });
AccountDeletionLogSchema.index({ createdAt: -1 });

module.exports = mongoose.model('AccountDeletionLog', AccountDeletionLogSchema);
