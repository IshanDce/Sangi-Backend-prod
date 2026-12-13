import { Request, Response } from "express";
import bcrypt from "bcryptjs";
import { User } from "../../models/User";
import { StaffProfile } from "../../models/StaffProfile";
import { Review } from "../../models/Review";
import { AuthRequest } from "../../middleware/auth";
import { processReferral } from "../../helpers/referral";
import { imagekit } from "../../config/imagekit";

const MASSAGE_SLUGS = new Set([
  "full_body_massage",
  "head_shoulder_massage",
  "deep_tissue_massage",
  "foot_massage",
  "ayurvedic_massage",
]);

const hasMassageService = (services?: string[]): boolean => {
  if (!Array.isArray(services)) return false;
  return services.some((s) => {
    const clean = String(s || "").toLowerCase().trim();
    return MASSAGE_SLUGS.has(clean) || clean.includes("massage");
  });
};

// ─── Step 1: POST /api/v1/staff/register/step1
export const registerStep1 = async (req: Request, res: Response): Promise<void> => {
  try {
    const { fullName, email, phone, password, experience, about, referralCode } = req.body;
    const existing = await User.findOne({ $or: [{ phone }, { email }] });
    if (existing) { res.status(409).json({ success: false, message: "Phone or email already registered" }); return; }

    const passwordHash = await bcrypt.hash(password, 12);
    const user = await User.create({ fullName, email, phone, passwordHash, role: "staff" });

    // Process referral if a code was provided
    if (referralCode) {
      await processReferral(String(user._id), referralCode, phone);
    }
    // No default coords — staff must push real GPS to appear in search
    const staffProfile = await StaffProfile.create({ userId: user._id, experience, about });

    res.status(201).json({ success: true, message: "Step 1 complete. Verify OTP.", userId: user._id, staffProfileId: staffProfile._id });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── Step 2: PUT /api/v1/staff/register/step2-services
export const registerStep2Services = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { services, massageClientPreference } = req.body;
    const updateFields: Record<string, unknown> = { services };
    if (['male', 'female', 'both'].includes(massageClientPreference)) {
      updateFields.massageClientPreference = massageClientPreference;
    }
    const profile = await StaffProfile.findOneAndUpdate(
      { userId: req.user!.id },
      updateFields,
      { new: true }
    );
    res.json({ success: true, staffProfile: profile });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── Step 3: PUT /api/v1/staff/register/step3-availability
export const registerStep3Availability = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { availability } = req.body;
    const profile = await StaffProfile.findOneAndUpdate(
      { userId: req.user!.id },
      { availability },
      { new: true }
    );
    res.json({ success: true, staffProfile: profile });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── Step 4: POST /api/v1/staff/register/step4-kyc  (multipart: aadhaarFront, aadhaarBack, panCard, optional policeVerification)
export const registerStep4Kyc = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const files = (req.files as { [fieldname: string]: Express.Multer.File[] }) || {};
    const existingProfile = await StaffProfile.findOne({ userId: req.user!.id });
    const needsPolice = hasMassageService(existingProfile?.services);

    if (
      needsPolice &&
      !files.policeVerification?.[0] &&
      !existingProfile?.policeVerification?.documentUrl
    ) {
      res.status(400).json({
        success: false,
        message: "Police Verification Certificate (Image or PDF) is required for Massage & Spa services.",
      });
      return;
    }

    const uploadFile = async (file: Express.Multer.File, folder: string, name: string) => {
      const isPdf = file.mimetype === "application/pdf";
      const ext = isPdf ? "pdf" : file.mimetype === "image/png" ? "png" : "jpg";
      const b64 = file.buffer.toString("base64");
      const r = await imagekit.upload({
        file: b64,
        fileName: `${name}_${req.user!.id}_${Date.now()}.${ext}`,
        folder,
      });
      return { url: r.url, fileType: (isPdf ? "pdf" : "image") as "pdf" | "image" };
    };

    const aadhaarFrontRes = files.aadhaarFront?.[0]
      ? await uploadFile(files.aadhaarFront[0], "/sangi/kyc/aadhaar/", "aadhaar_front")
      : undefined;
    const aadhaarBackRes = files.aadhaarBack?.[0]
      ? await uploadFile(files.aadhaarBack[0], "/sangi/kyc/aadhaar/", "aadhaar_back")
      : undefined;
    const panCardRes = files.panCard?.[0]
      ? await uploadFile(files.panCard[0], "/sangi/kyc/pan/", "pan")
      : undefined;
    const policeRes = files.policeVerification?.[0]
      ? await uploadFile(files.policeVerification[0], "/sangi/kyc/police/", "police_verification")
      : undefined;

    const updatePayload: Record<string, unknown> = {
      kycStatus: "pending",
      ...(aadhaarFrontRes ? { "kyc.aadhaarFrontUrl": aadhaarFrontRes.url } : {}),
      ...(aadhaarBackRes ? { "kyc.aadhaarBackUrl": aadhaarBackRes.url } : {}),
      ...(panCardRes ? { "kyc.panCardUrl": panCardRes.url } : {}),
    };

    if (policeRes) {
      updatePayload.policeVerificationStatus = "pending";
      updatePayload.isPoliceVerified = false;
      updatePayload.policeVerification = {
        documentUrl: policeRes.url,
        fileType: policeRes.fileType,
        submittedAt: new Date(),
      };
    }

    const profile = await StaffProfile.findOneAndUpdate(
      { userId: req.user!.id },
      updatePayload,
      { new: true }
    );
    res.json({
      success: true,
      kycStatus: "pending",
      policeVerificationStatus: profile?.policeVerificationStatus || "not_submitted",
      staffProfile: profile,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── POST /api/v1/staff/me/police-verification (pre-existing or re-uploading staff)
export const submitPoliceVerification = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const file = req.file;
    if (!file) {
      res.status(400).json({ success: false, message: "Please select a Police Verification Image or PDF file." });
      return;
    }

    const isPdf = file.mimetype === "application/pdf";
    const ext = isPdf ? "pdf" : file.mimetype === "image/png" ? "png" : "jpg";
    const b64 = file.buffer.toString("base64");
    const uploaded = await imagekit.upload({
      file: b64,
      fileName: `police_verification_${req.user!.id}_${Date.now()}.${ext}`,
      folder: "/sangi/kyc/police/",
    });

    const profile = await StaffProfile.findOneAndUpdate(
      { userId: req.user!.id },
      {
        policeVerificationStatus: "pending",
        isPoliceVerified: false,
        policeVerification: {
          documentUrl: uploaded.url,
          fileType: isPdf ? "pdf" : "image",
          submittedAt: new Date(),
        },
      },
      { new: true }
    );

    if (!profile) {
      res.status(404).json({ success: false, message: "Staff profile not found" });
      return;
    }

    res.json({
      success: true,
      message: "Police verification submitted for Admin review.",
      policeVerificationStatus: "pending",
      profile,
    });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── GET /api/v1/staff/search?service=X&lat=Y&lng=Z&radius=20
// Falls back to caller's last-known location (lastLocationUpdateAt < 30 min ago)
// if lat/lng are not provided in the query — keeps the km shown in customer app accurate.
// radius (optional) — search radius in km, default 20, clamped 5–50.
export const searchStaff = async (req: Request, res: Response): Promise<void> => {
  try {
    const { service, lat, lng, radius, massageFor } = req.query;
    const matchStage: Record<string, unknown> = { kycStatus: { $in: ["approved", "pending", "not_submitted"] } };
    if (service) {
      matchStage.services = service;
      const cleanSvc = String(service).toLowerCase().trim();
      if (MASSAGE_SLUGS.has(cleanSvc) || cleanSvc.includes("massage")) {
        // Strict Safety Gate: Only Police-Verified staff appear to customers for Massage & Spa
        matchStage.policeVerificationStatus = "approved";
        matchStage.isPoliceVerified = true;
      }
    }
    if (massageFor === "male" || massageFor === "female") {
      matchStage.$or = [
        { massageClientPreference: { $in: [massageFor, "both", null] } },
        { massageClientPreference: { $exists: false } },
      ];
    }

    // ─── Resolve origin coordinates ───
    let latitude: number | undefined;
    let longitude: number | undefined;

    if (lat && lng) {
      const parsedLat = parseFloat(lat as string);
      const parsedLng = parseFloat(lng as string);
      if (!Number.isNaN(parsedLat) && !Number.isNaN(parsedLng)) {
        latitude = parsedLat;
        longitude = parsedLng;
      }
    }

    // Fallback to caller's stored last-known location if query is missing or stale
    if ((latitude === undefined || longitude === undefined) && (req as any).user?.id) {
      const caller = await User.findById((req as any).user.id).select(
        "lastKnownLat lastKnownLng lastLocationUpdateAt"
      );
      if (caller?.lastKnownLat != null && caller?.lastKnownLng != null) {
        const ageMs = caller.lastLocationUpdateAt
          ? Date.now() - new Date(caller.lastLocationUpdateAt).getTime()
          : Infinity;
        const STALE_MS = 30 * 60 * 1000; // 30 min
        if (ageMs < STALE_MS) {
          latitude = caller.lastKnownLat;
          longitude = caller.lastKnownLng;
        }
      }
    }

    let staffProfiles: any[];

    if (latitude !== undefined && longitude !== undefined) {
      // Radius from client (km), default 20, clamped 5–50
      const radiusKm = Math.min(50, Math.max(5, radius ? parseFloat(radius as string) || 20 : 20));
      const MAX_DISTANCE_METERS = radiusKm * 1000;
      const STALE_MS = 30 * 60 * 1000; // 30 min — staff must have pushed location recently
      const freshEnough = new Date(Date.now() - STALE_MS);

      // Build match stage including service filter AND require a recent real
      // location push — profiles still sitting on default coords or with no
      // GPS update at all are excluded so customers don't see fake distances.
      const geoMatch: Record<string, unknown> = {
        ...matchStage,
        lastLocationUpdateAt: { $gte: freshEnough },
        location: { $exists: true, $ne: null },
      };

      staffProfiles = await StaffProfile.aggregate([
        {
          $geoNear: {
            near: { type: "Point", coordinates: [longitude, latitude] },
            distanceField: "distMeters",
            maxDistance: MAX_DISTANCE_METERS,
            spherical: true,
            query: geoMatch,
          },
        },
        { $lookup: { from: "users", localField: "userId", foreignField: "_id", as: "userInfo" } },
        { $unwind: { path: "$userInfo", preserveNullAndEmptyArrays: false } },
        {
          $project: {
            _id: "$userInfo._id",
            fullName: "$userInfo.fullName",
            profilePhotoUrl: "$userInfo.profilePhotoUrl",
            title: 1,
            rating: 1,
            reviewCount: 1,
            services: 1,
            massageClientPreference: { $ifNull: ["$massageClientPreference", "both"] },
            about: 1,
            experience: 1,
            serviceArea: 1,
            availability: 1,
            isKycVerified: { $eq: ["$kycStatus", "approved"] },
            kycStatus: 1,
            isPoliceVerified: { $eq: ["$policeVerificationStatus", "approved"] },
            policeVerificationStatus: { $ifNull: ["$policeVerificationStatus", "not_submitted"] },
            distanceKm: { $divide: ["$distMeters", 1000] },
          },
        },
      ]);
    } else {
      // No customer coords → list KYC-approved staff with a recent location
      // (still ranked without distance so the UI can show "—")
      const STALE_MS = 30 * 60 * 1000;
      const freshEnough = new Date(Date.now() - STALE_MS);

      const profiles = await StaffProfile.find({
        ...matchStage,
        lastLocationUpdateAt: { $gte: freshEnough },
        location: { $exists: true, $ne: null },
      })
        .populate("userId", "fullName profilePhotoUrl")
        .limit(50);

      staffProfiles = profiles.map((p) => {
        const user = p.userId as unknown as { _id: string; fullName: string; profilePhotoUrl?: string };
        return {
          _id: user._id,
          fullName: user.fullName,
          profilePhotoUrl: user.profilePhotoUrl,
          title: p.title,
          rating: p.rating,
          reviewCount: p.reviewCount,
          services: p.services,
          massageClientPreference: p.massageClientPreference || "both",
          about: p.about,
          experience: p.experience,
          serviceArea: p.serviceArea,
          availability: p.availability,
          isKycVerified: p.kycStatus === "approved",
          kycStatus: p.kycStatus,
          isPoliceVerified: p.policeVerificationStatus === "approved",
          policeVerificationStatus: p.policeVerificationStatus || "not_submitted",
          distanceKm: null,
        };
      });
    }

    res.json({ success: true, staff: staffProfiles });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── GET /api/v1/staff/:staffId/profile
export const getStaffProfile = async (req: Request, res: Response): Promise<void> => {
  try {
    const profile = await StaffProfile.findOne({ userId: req.params.staffId }).populate("userId", "fullName profilePhotoUrl");
    if (!profile) { res.status(404).json({ success: false, message: "Staff not found" }); return; }

    const reviews = await Review.find({ staffId: req.params.staffId })
      .populate("customerId", "fullName profilePhotoUrl")
      .sort({ createdAt: -1 })
      .limit(10);

    // Flatten for the customer app — populate userId and derive isKycVerified
    const profileObj = profile.toObject() as unknown as Record<string, unknown>;
    const userObj = profileObj.userId as Record<string, unknown> | undefined;
    const flatProfile = {
      ...profileObj,
      fullName: userObj?.fullName,
      profilePhotoUrl: userObj?.profilePhotoUrl,
      isKycVerified: profileObj.kycStatus === "approved",
    };

    res.json({ success: true, profile: flatProfile, reviews });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── GET /api/v1/staff/me/profile  (staff sees their own full profile for editing)
export const getMyProfile = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const profile = await StaffProfile.findOne({ userId: req.user!.id }).populate("userId", "fullName profilePhotoUrl email phone");
    if (!profile) { res.status(404).json({ success: false, message: "Staff profile not found" }); return; }

    const profileObj = profile.toObject() as unknown as Record<string, unknown>;
    const userObj = profileObj.userId as Record<string, unknown> | undefined;
    const flatProfile = {
      ...profileObj,
      fullName: userObj?.fullName,
      profilePhotoUrl: userObj?.profilePhotoUrl,
      email: userObj?.email,
      phone: userObj?.phone,
      isKycVerified: profileObj.kycStatus === "approved",
    };

    res.json({ success: true, profile: flatProfile });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};


export const updateMyProfile = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { title, about, serviceArea } = req.body;
    const profile = await StaffProfile.findOneAndUpdate({ userId: req.user!.id }, { title, about, serviceArea }, { new: true });
    res.json({ success: true, profile });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── PUT /api/v1/staff/me/services
export const updateMyServices = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { services, massageClientPreference } = req.body;
    const updateFields: Record<string, unknown> = { services };
    if (['male', 'female', 'both'].includes(massageClientPreference)) {
      updateFields.massageClientPreference = massageClientPreference;
    }
    const profile = await StaffProfile.findOneAndUpdate(
      { userId: req.user!.id },
      updateFields,
      { new: true }
    );
    res.json({ success: true, profile });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── PUT /api/v1/staff/me/availability
export const updateMyAvailability = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { availability } = req.body;
    const profile = await StaffProfile.findOneAndUpdate({ userId: req.user!.id }, { availability }, { new: true });
    res.json({ success: true, profile });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── PUT /api/v1/staff/me/bank-account
export const updateBankAccount = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { accountHolderName, accountNumber, ifscCode, bankName, upiId } = req.body;
    const profile = await StaffProfile.findOne({ userId: req.user!.id });
    const user = await User.findById(req.user!.id);

    const existingStaffBank = (profile?.bankAccount as any) || {};
    const existingUserBank = user?.bankAccount || {};

    const bankDetails = {
      accountHolderName: (accountHolderName && String(accountHolderName).trim())
        ? String(accountHolderName).trim()
        : (existingStaffBank.accountHolderName || existingUserBank.accountHolderName || user?.fullName || 'Staff'),
      accountNumber: (accountNumber !== undefined && accountNumber !== null && String(accountNumber).trim() !== '')
        ? String(accountNumber).trim()
        : (existingStaffBank.accountNumber || existingUserBank.accountNumber || ''),
      ifscCode: (ifscCode !== undefined && ifscCode !== null && String(ifscCode).trim() !== '')
        ? String(ifscCode).trim().toUpperCase()
        : (existingStaffBank.ifscCode || existingUserBank.ifscCode || ''),
      bankName: (bankName !== undefined && bankName !== null && String(bankName).trim() !== '')
        ? String(bankName).trim()
        : (existingStaffBank.bankName || existingUserBank.bankName || 'Bank'),
      upiId: (upiId !== undefined && upiId !== null && String(upiId).trim() !== '')
        ? String(upiId).trim()
        : (existingStaffBank.upiId || existingUserBank.upiId || ''),
    };

    const updatedProfile = await StaffProfile.findOneAndUpdate(
      { userId: req.user!.id },
      { bankAccount: bankDetails },
      { new: true }
    );

    if (user) {
      user.bankAccount = bankDetails;
      await user.save();
    }

    res.json({ success: true, profile: updatedProfile, bankAccount: bankDetails });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// 📍 Location update
export const updateMyLocation = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const { lat, lng } = req.body;
    if (lat === undefined || lng === undefined || lat === null || lng === null) {
      res.status(400).json({ success: false, message: "lat and lng are required" });
      return;
    }
    const latNum = parseFloat(lat);
    const lngNum = parseFloat(lng);
    if (Number.isNaN(latNum) || Number.isNaN(lngNum)) {
      res.status(400).json({ success: false, message: "lat and lng must be numeric" });
      return;
    }
    const now = new Date();
    await Promise.all([
      StaffProfile.findOneAndUpdate(
        { userId: req.user!.id },
        {
          location: { type: "Point", coordinates: [lngNum, latNum] },
          lastLocationUpdateAt: now,
        },
        { new: true }
      ),
      User.findByIdAndUpdate(req.user!.id, {
        lastKnownLat: latNum,
        lastKnownLng: lngNum,
        lastLocationUpdateAt: now,
      }),
    ]);
    res.json({ success: true, message: "Location updated" });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── POST /api/v1/staff/me/portfolio  (upload 1-5 portfolio images, multipart)
export const uploadPortfolio = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const profile = await StaffProfile.findOne({ userId: req.user!.id });
    if (!profile) { res.status(404).json({ success: false, message: "Staff profile not found" }); return; }

    const MAX_PORTFOLIO = 10;
    const currentCount = profile.portfolio?.length ?? 0;

    const files = req.files as Express.Multer.File[];
    if (!files || files.length === 0) {
      res.status(400).json({ success: false, message: "No images provided" });
      return;
    }
    if (currentCount + files.length > MAX_PORTFOLIO) {
      res.status(400).json({
        success: false,
        message: `Portfolio limit is ${MAX_PORTFOLIO} images. You have ${currentCount}, trying to add ${files.length}.`,
      });
      return;
    }

    const uploadedImages: { url: string; caption?: string; uploadedAt: Date }[] = [];
    for (const file of files) {
      const b64 = file.buffer.toString("base64");
      const result = await imagekit.upload({
        file: b64,
        fileName: `portfolio_${req.user!.id}_${Date.now()}.jpg`,
        folder: "/sangi/portfolio/",
      });
      uploadedImages.push({ url: result.url, uploadedAt: new Date() });
    }

    profile.portfolio = [...(profile.portfolio ?? []), ...uploadedImages];
    await profile.save();

    res.json({ success: true, portfolio: profile.portfolio });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

// ─── DELETE /api/v1/staff/me/portfolio/:imageIndex
export const deletePortfolioImage = async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const index = parseInt(req.params.imageIndex as string, 10);
    const profile = await StaffProfile.findOne({ userId: req.user!.id });
    if (!profile) { res.status(404).json({ success: false, message: "Staff profile not found" }); return; }

    if (isNaN(index) || index < 0 || index >= (profile.portfolio?.length ?? 0)) {
      res.status(400).json({ success: false, message: "Invalid image index" });
      return;
    }

    profile.portfolio.splice(index, 1);
    await profile.save();

    res.json({ success: true, portfolio: profile.portfolio });
  } catch (err) {
    res.status(500).json({ success: false, message: String(err) });
  }
};

