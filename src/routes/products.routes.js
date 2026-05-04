import { Router } from 'express';
import multer from 'multer';
import {
  listProducts,
  getProduct,
  patchProduct,
  postProduct,
  removeProduct,
  postMedia,
  listCategories,
  postCategory,
  listTags,
  postTag,
} from '../controllers/products.controller.js';

const router = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

router.get('/', listProducts);
router.post('/', postProduct);
router.post('/media', upload.single('file'), postMedia);
router.get('/categories', listCategories);
router.post('/categories', postCategory);
router.get('/tags', listTags);
router.post('/tags', postTag);
router.get('/:id', getProduct);
router.put('/:id', patchProduct);
router.delete('/:id', removeProduct);

export default router;
