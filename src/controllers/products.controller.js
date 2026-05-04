import { asyncHandler } from '../middleware/asyncHandler.js';
import { cacheable, invalidate } from '../utils/cache.js';
import {
  fetchAllProducts,
  fetchProduct,
  updateProduct,
  createProduct,
  deleteProduct,
  uploadMedia,
  fetchAllCategories,
  createCategory,
  fetchAllTags,
  createTag,
} from '../services/woo.service.js';

const invalidateAll = () =>
  Promise.all([invalidate('products:'), invalidate('dashboard:')]);

export const listProducts = asyncHandler(async (req, res) => {
  if (req.query.refresh === '1') await invalidate('products:');
  const data = await cacheable('products:all', undefined, fetchAllProducts);
  res.json({ count: data.length, items: data });
});

export const getProduct = asyncHandler(async (req, res) => {
  const data = await fetchProduct(req.params.id);
  res.json(data);
});

export const patchProduct = asyncHandler(async (req, res) => {
  const data = await updateProduct(req.params.id, req.body);
  await invalidateAll();
  res.json(data);
});

export const postProduct = asyncHandler(async (req, res) => {
  const data = await createProduct(req.body);
  await invalidateAll();
  res.status(201).json(data);
});

export const removeProduct = asyncHandler(async (req, res) => {
  const data = await deleteProduct(req.params.id);
  await invalidateAll();
  res.json(data);
});

export const postMedia = asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'file required' });
  const data = await uploadMedia({
    buffer: req.file.buffer,
    filename: req.file.originalname,
    mimetype: req.file.mimetype,
  });
  res.json({ id: data.id, url: data.source_url });
});

export const listCategories = asyncHandler(async (req, res) => {
  const data = await fetchAllCategories();
  res.json(data);
});
export const postCategory = asyncHandler(async (req, res) => {
  const data = await createCategory(req.body);
  await invalidateAll();
  res.status(201).json(data);
});

export const listTags = asyncHandler(async (req, res) => {
  const data = await fetchAllTags();
  res.json(data);
});
export const postTag = asyncHandler(async (req, res) => {
  const data = await createTag(req.body);
  await invalidateAll();
  res.status(201).json(data);
});
