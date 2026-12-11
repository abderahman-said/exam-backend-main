const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();
const jwt = require('jsonwebtoken');

async function run() {
  const t = await prisma.teacher.findFirst();
  console.log('Teacher:', t?.id, t?.name);
  const token = jwt.sign({ id: t?.id, role: 'teacher' }, process.env.JWT_SECRET || 'smart-exam-secret-key-2026', { expiresIn: '7d' });
  console.log('VALID_TOKEN=' + token);
  await prisma.$disconnect();
}
run();
