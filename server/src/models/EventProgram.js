const mongoose = require('mongoose');

const SubProgramSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    isGroup: { type: Boolean, default: false },
  },
  { _id: true }
);

const EventProgramSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['single', 'multi'], required: true, index: true },
    name: { type: String, required: true, trim: true },
    targetAudience: { type: String, default: 'General', trim: true },
    targetGroups: { type: [String], default: [] },
    registrationStartDate: { type: Date },
    registrationEndDate: { type: Date },
    programDate: { type: Date },
    description: { type: String, default: '' },
    subPrograms: { type: [SubProgramSchema], default: [] },
    isRegistrationOpen: { type: Boolean, default: false, index: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('EventProgram', EventProgramSchema);
