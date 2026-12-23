---
title: "หัวหน้าทีมเทรนโมเดลของ DeepMind เล่าเบื้องหลัง Gemini 4 คัมแบ็คกลับมาเก่งได้อย่างไร"
excerpt: "Melvin Johnson หัวหน้าฝ่าย post-training ของ Google DeepMind ให้สัมภาษณ์ผ่านบล็อกอย่างเป็นทางการของกูเกิล ถึงเบื้องหลังการ \\\"กลับมา\\\" ของโมเดลตระกูล Gemini 4 ที่ทำผลงานได้ดี และออกโมเดลใหม่ต่อเนื่องรัวๆ ในช่วง 2-3 เดือนนี้"
category: "ไอที/เทคโนโลยี"
featured: false
image: "/images/news/ai-model-dec-23-bn152477.jpg"
imageCredit: "ภาพ: Blognone"
imageSourceUrl: "https://www.blognone.com/sites/default/files/news-feature-image/2026/2026-12/thought_leadership_roundtable_op.width-2200.format-webp.webp"
imageRights: source_thumbnail
sourceName: "Blognone"
sourceUrl: "https://www.blognone.com/node/152477"
publishedAt: 2026-12-23
author: "Blognone"
rightsModel: excerpt_only
---

Melvin Johnson หัวหน้าฝ่าย post-training ของ Google DeepMind ให้สัมภาษณ์ผ่านบล็อกอย่างเป็นทางการของกูเกิล ถึงเบื้องหลังการ "กลับมา" ของโมเดลตระกูล Gemini 4 ที่ทำผลงานได้ดี และออกโมเดลใหม่ต่อเนื่องรัวๆ ในช่วง 2-3 เดือนนี้

Johnson ยอมรับตรงๆ ว่าหลัง Gemini 3 ทำคะแนนทดสอบได้ดีเมื่อปีที่แล้ว แต่พอถึงยุค agentic coding ก็ต้องยอมรับว่า Gemini ทำได้ไม่ดีจริงๆ ยังตามหลังคู่แข่งอีกไกล สิ่งที่กูเกิลทำคือกลับไปทำพื้นฐานให้ดี ตั้งแต่ข้อมูลที่ใช้เทรนเรื่อง coding/agentic, ปรับสูตรการเทรน และปรับปรุงวิธีการประเมินคุณภาพของโมเดลใหม่ทั้งหมด

ในขณะเดียวกัน กูเกิลก็ใช้วิธีปรับย่อย Gemini Flash 3.5 ไล่มาจนถึง 3.8 ขนานกันไปด้วย เพื่อรอกระบวนการ pre-training ที่ทะเยอทะยานที่สุดรันเสร็จออกมาเป็นโมเดลฐาน (base model) ตัวใหม่ แล้วยังนำสิ่งที่เรียนรู้จากตอนทำ Flash 3.5-3.8 ใส่เพิ่มเข้ามา ผลลัพธ์คือการออกโมเดลใหม่ต่อเนื่องแบบที่เห็น
