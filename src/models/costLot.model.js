import mongoose from 'mongoose';

const costLotSchema = new mongoose.Schema(
  {
    productId: { type: Number, required: true },
    variationId: { type: Number, default: null },
    cost: { type: Number, required: true, min: 0 },
    quantity: { type: Number, default: 0, min: 0 },
    shippingMethod: {
      type: String,
      enum: ['air', 'ship', 'land', 'other', null],
      default: null,
    },
    notes: { type: String, default: '' },
    receivedAt: { type: Date, required: true },
    isMigrated: { type: Boolean, default: false },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  { timestamps: true },
);

costLotSchema.index({ productId: 1, variationId: 1, receivedAt: -1 });

costLotSchema.methods.toJSON = function () {
  const o = this.toObject();
  o.id = o._id.toString();
  delete o._id;
  delete o.__v;
  return o;
};

export const CostLot = mongoose.model('CostLot', costLotSchema);
